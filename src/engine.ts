import axios from 'axios';
import { ClientConfig, ClientRuntimeStatus } from './types';
import { getRecentHistoryEntries, addHistoryEntry } from './history';
import { generateContent } from './openai';
import { fetchExistingBlogPosts, publishToGithub } from './github';

const RETRY_DELAY_MS = 60 * 60 * 1000; // 1 hour
const WEBHOOK_TIMEOUT_MS = 30_000;

export interface RunJobOptions {
  isRetry?: boolean;
  dryRun?: boolean;
  onScheduleRetry?: (client: ClientConfig) => void;
  statusMap?: Map<string, ClientRuntimeStatus>;
}

function getOrInitStatus(
  client: ClientConfig,
  statusMap?: Map<string, ClientRuntimeStatus>
): ClientRuntimeStatus | undefined {
  if (!statusMap) return undefined;
  let status = statusMap.get(client.clientId);
  if (!status) {
    status = {
      clientId: client.clientId,
      cronSchedule: client.cronSchedule,
      consecutiveFailures: 0,
    };
    statusMap.set(client.clientId, status);
  }
  return status;
}

export async function runClientJob(
  client: ClientConfig,
  options: RunJobOptions = {}
): Promise<void> {
  const { isRetry = false, dryRun = false, onScheduleRetry, statusMap } = options;
  const logPrefix = `[${client.clientId}${isRetry ? ' - RETRY' : ''}${dryRun ? ' - DRY RUN' : ''}]`;
  const startedAt = new Date().toISOString();
  const status = getOrInitStatus(client, statusMap);
  if (status) {
    status.lastRunAt = startedAt;
  }

  console.log(`${logPrefix} Starting SEO content generation job...`);

  try {
    // 1. Load local rich history AND sync real published posts from GitHub
    const [historyEntries, existingPosts] = await Promise.all([
      getRecentHistoryEntries(client.clientId, 60),
      fetchExistingBlogPosts(client),
    ]);
    console.log(
      `${logPrefix} Context loaded: ${historyEntries.length} local history entries, ${existingPosts.length} live GitHub posts.`
    );

    // 2. Two-stage SEO generation + quality gate
    console.log(`${logPrefix} Running SEO Strategist -> Writer -> Quality Gate...`);
    const article = await generateContent(client, historyEntries, existingPosts);
    console.log(
      `${logPrefix} Generated "${article.title}" (slug=${article.slug}, quality=${article.seoMeta?.qualityScore ?? 'n/a'}/100)`
    );

    if (dryRun) {
      console.log(`${logPrefix} DRY RUN complete — skipping GitHub publish, history write, and webhook.`);
      console.log(`${logPrefix} SEO Meta:`, JSON.stringify(article.seoMeta, null, 2));
      console.log(`${logPrefix} Related Slugs:`, article.relatedSlugs);
      return;
    }

    // 3. Publish to GitHub (with automatic slug collision protection)
    console.log(`${logPrefix} Publishing to GitHub (${client.githubRepo})...`);
    const finalSlug = await publishToGithub(client, article, existingPosts);

    // 4. Update rich local history
    console.log(`${logPrefix} Updating history...`);
    await addHistoryEntry(client.clientId, {
      title: article.title,
      date: article.date,
      slug: finalSlug,
      pillarId: article.seoMeta?.pillarId,
      clusterId: article.seoMeta?.clusterId,
      primaryKeyword: article.seoMeta?.primaryKeyword,
      formatId: article.seoMeta?.formatId,
      searchIntent: article.seoMeta?.searchIntent,
      openingHookId: article.seoMeta?.openingHookId,
    });

    // 5. Trigger Coolify redeploy webhook with explicit timeout (never hangs the queue!)
    let webhookStatus = 'not_configured';
    if (client.deployWebhookUrl) {
      console.log(`${logPrefix} Triggering redeploy webhook: ${client.deployWebhookUrl}`);
      try {
        const headers: Record<string, string> = {};
        if (process.env.COOLIFY_API_TOKEN) {
          headers.Authorization = `Bearer ${process.env.COOLIFY_API_TOKEN}`;
        }
        const resp = await axios.get(client.deployWebhookUrl, {
          headers,
          timeout: WEBHOOK_TIMEOUT_MS,
        });
        webhookStatus = `ok (${resp.status})`;
        console.log(`${logPrefix} Redeploy webhook succeeded (HTTP ${resp.status}).`);
      } catch (webhookErr: any) {
        const errDetail = webhookErr?.response?.status
          ? `HTTP ${webhookErr.response.status}: ${JSON.stringify(webhookErr.response.data)}`
          : webhookErr?.code || webhookErr?.message;
        webhookStatus = `failed (${errDetail})`;
        console.error(
          `${logPrefix} Redeploy webhook failed (article WAS published to GitHub): ${errDetail}`
        );
      }
    }

    if (status) {
      status.lastSuccessAt = new Date().toISOString();
      status.lastPublishedSlug = finalSlug;
      status.lastPublishedTitle = article.title;
      status.lastQualityScore = article.seoMeta?.qualityScore;
      status.lastWebhookStatus = webhookStatus;
      status.lastError = undefined;
      status.consecutiveFailures = 0;
    }

    console.log(`${logPrefix} Job completed successfully.`);
  } catch (error: any) {
    const errMsg = error?.response?.data
      ? `${error.message} (${JSON.stringify(error.response.data).slice(0, 300)})`
      : error?.message || String(error);
    console.error(`${logPrefix} Job failed: ${errMsg}`, error);

    if (status) {
      status.lastError = `${new Date().toISOString()}: ${errMsg}`;
      status.consecutiveFailures += 1;
    }

    if (!isRetry && !dryRun) {
      console.log(`${logPrefix} Scheduling serialized retry in 1 hour...`);
      setTimeout(() => {
        if (onScheduleRetry) {
          onScheduleRetry(client);
        } else {
          runClientJob(client, { isRetry: true, statusMap }).catch(err => {
            console.error(`[${client.clientId} - RETRY] Retry job failed:`, err);
          });
        }
      }, RETRY_DELAY_MS);
    } else if (isRetry) {
      console.error(`${logPrefix} Retry failed. Waiting for next scheduled cron.`);
    }
  }
}
