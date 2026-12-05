import axios from 'axios';
import { ClientConfig, getPublishMode } from './config';
import { fetchExistingArticles, publishToGithub, PublishResult } from './github';
import { addHistoryEntry, getClientHistory } from './history';
import { generateContent, QualityGateError } from './openai';
import { selectNextTopic } from './topics';
import { sendErrorAlert, sendPrReadyNotification } from './alerts';

export const JOB_TIMEOUT_MS = Number(process.env.JOB_TIMEOUT_MS || String(5 * 60 * 1000)); // 5 minutes hard cap
const WEBHOOK_TIMEOUT_MS = 15_000;

export interface JobRunResult {
  clientId: string;
  publishResult: PublishResult;
  title: string;
  topicId: string;
  wordCount: number;
  warnings: string[];
}

function withHardTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout after ${Math.round(timeoutMs / 1000)}s during ${label}`));
    }, timeoutMs);

    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function formatError(err: any): string {
  if (err?.response?.status) {
    const body =
      typeof err.response.data === 'string'
        ? err.response.data.slice(0, 300)
        : JSON.stringify(err.response.data || {}).slice(0, 300);
    return `HTTP ${err.response.status}: ${err.message} | ${body}`;
  }
  return err?.message || String(err);
}

async function executeClientPipeline(client: ClientConfig, logPrefix: string): Promise<JobRunResult> {
  // 1. Sync existing articles from GitHub (Single Source of Truth) + local history
  console.log(`${logPrefix} Syncing existing posts from GitHub & history...`);
  const [existingArticles, history] = await Promise.all([
    fetchExistingArticles(client),
    getClientHistory(client.clientId, 150),
  ]);
  console.log(
    `${logPrefix} Found ${existingArticles.length} existing repo posts, ${history.length} local history entries.`
  );

  // 2. Select next uncovered topic from structured backlog / B2C intent matrix
  const topic = await selectNextTopic(client, existingArticles, history, new Date());
  console.log(
    `${logPrefix} Selected topic "${topic.id}" (pillar: ${topic.pillar}, kw: "${topic.primaryKeyword}")`
  );

  // 3. Research (web_search) + Generate + Sanitize + Quality Gate
  const outcome = await generateContent(client, topic, existingArticles);
  const { article, quality, sources } = outcome;

  // 4. Publish to GitHub (PR for B2B, direct commit for B2C)
  const publishMode = getPublishMode(client);
  console.log(`${logPrefix} Publishing to GitHub (mode=${publishMode})...`);
  const publishResult = await publishToGithub(client, article, existingArticles, {
    topicId: topic.id,
    pillar: topic.pillar,
    primaryKeyword: topic.primaryKeyword,
    wordCount: quality.stats.wordCount,
    warnings: quality.warnings,
    sources,
    internalLinksVerified: quality.stats.internalLinksVerified,
  });

  // 5. Save rich history entry
  await addHistoryEntry(client.clientId, {
    title: article.title,
    slug: publishResult.slug,
    date: article.date,
    topicId: topic.id,
    pillar: topic.pillar,
    primaryKeyword: topic.primaryKeyword,
    publishMode: publishResult.mode,
    url: publishResult.url,
  });

  // 6. Trigger Coolify redeploy ONLY on direct publishes (PRs deploy after merge)
  if (publishResult.mode === 'direct' && client.deployWebhookUrl) {
    console.log(`${logPrefix} Triggering Coolify redeploy webhook (timeout ${WEBHOOK_TIMEOUT_MS}ms)...`);
    try {
      const headers: Record<string, string> = {};
      if (process.env.COOLIFY_API_TOKEN) {
        headers['Authorization'] = `Bearer ${process.env.COOLIFY_API_TOKEN}`;
      }
      await axios.post(
        client.deployWebhookUrl,
        {},
        {
          headers,
          timeout: WEBHOOK_TIMEOUT_MS,
        }
      );
      console.log(`${logPrefix} Redeploy triggered successfully.`);
    } catch (webhookErr: any) {
      const msg = formatError(webhookErr);
      console.error(`${logPrefix} Redeploy webhook failed (article was published): ${msg}`);
      await sendErrorAlert({
        clientId: client.clientId,
        stage: 'coolify-webhook',
        errorMessage: msg,
        details: [`Artykuł został opublikowany: ${publishResult.url}`, 'Webhook Coolify nie odpowiedział poprawnie.'],
        willRetry: false,
      });
    }
  } else if (publishResult.mode === 'pr') {
    await sendPrReadyNotification({
      clientId: client.clientId,
      title: article.title,
      slug: publishResult.slug,
      primaryKeyword: topic.primaryKeyword,
      prUrl: publishResult.url,
      wordCount: quality.stats.wordCount,
      warnings: quality.warnings,
      sources,
    });
  }

  console.log(`${logPrefix} Job completed successfully -> ${publishResult.url}`);
  return {
    clientId: client.clientId,
    publishResult,
    title: article.title,
    topicId: topic.id,
    wordCount: quality.stats.wordCount,
    warnings: quality.warnings,
  };
}

export async function runClientJob(
  client: ClientConfig,
  options: { isRetry?: boolean; onScheduleRetry?: (client: ClientConfig) => void } = {}
): Promise<JobRunResult | null> {
  const { isRetry = false, onScheduleRetry } = options;
  const logPrefix = `[${client.clientId}${isRetry ? ' - RETRY' : ''}]`;
  console.log(`${logPrefix} Starting content generation job...`);

  try {
    return await withHardTimeout(
      executeClientPipeline(client, logPrefix),
      JOB_TIMEOUT_MS,
      `runClientJob(${client.clientId})`
    );
  } catch (error: any) {
    const errorMessage = formatError(error);
    const isQualityFailure = error instanceof QualityGateError;
    const stage = isQualityFailure ? 'quality-gate' : 'pipeline';
    const details = isQualityFailure ? error.report.errors : [];

    console.error(`${logPrefix} Job failed at stage "${stage}": ${errorMessage}`);
    if (details.length > 0) {
      details.forEach((d) => console.error(`${logPrefix}   - ${d}`));
    }

    const isNonRetryableAuthOrQuota =
      /401|403|bad credentials|insufficient_quota|invalid_api_key/i.test(errorMessage);
    const willRetry = !isRetry && !isNonRetryableAuthOrQuota && Boolean(onScheduleRetry);

    // Always notify on final failures, and also immediately on auth/quota/quality-gate issues
    const isCriticalImmediate = isQualityFailure || isNonRetryableAuthOrQuota || !willRetry;

    if (isCriticalImmediate) {
      await sendErrorAlert({
        clientId: client.clientId,
        stage,
        errorMessage,
        details,
        willRetry,
      });
    }

    if (willRetry && onScheduleRetry) {
      onScheduleRetry(client);
    }

    throw error;
  }
}
