import 'dotenv/config';
import cron from 'node-cron';
import http from 'http';
import { ClientConfig, getPublishMode, loadClients } from './config';
import { JobRunResult, runClientJob } from './engine';
import { sendWatchdogAlert } from './alerts';

const QUEUE_DELAY_MS = Number(process.env.QUEUE_DELAY_MS || String(5 * 60 * 1000)); // 5 min between direct deploys
const RETRY_DELAY_MS = 60 * 60 * 1000; // 1 hour
const STUCK_THRESHOLD_MS = Number(process.env.STUCK_THRESHOLD_MS || String(15 * 60 * 1000)); // 15 min watchdog

interface QueueItem {
  client: ClientConfig;
  isRetry: boolean;
  enqueuedAt: string;
}

interface ClientRuntimeStatus {
  clientId: string;
  publishMode: string;
  cronSchedule: string;
  lastRunAt?: string;
  lastSuccessAt?: string;
  lastErrorAt?: string;
  lastError?: string;
  lastTitle?: string;
  lastUrl?: string;
  consecutiveFailures: number;
}

async function bootstrap() {
  console.log('Starting BROSYSTEMS SEO Content Engine v2...');

  const clients = await loadClients();
  if (clients.length === 0) {
    console.warn('No clients found in config/clients.json. Exiting.');
    process.exit(1);
  }

  console.log(`Loaded ${clients.length} clients from config.`);

  const jobQueue: QueueItem[] = [];
  let isProcessingQueue = false;
  let currentJobClientId: string | null = null;
  let currentJobStartedAt: number | null = null;
  let watchdogAlertSentForStartAt: number | null = null;
  const startedAt = new Date().toISOString();

  const clientStatuses = new Map<string, ClientRuntimeStatus>();
  for (const client of clients) {
    clientStatuses.set(client.clientId, {
      clientId: client.clientId,
      publishMode: getPublishMode(client),
      cronSchedule: client.cronSchedule,
      consecutiveFailures: 0,
    });
  }

  function enqueueClient(client: ClientConfig, isRetry: boolean = false, reason: string = 'cron'): boolean {
    // Avoid duplicating the exact same client if already queued
    const alreadyQueued = jobQueue.some((item) => item.client.clientId === client.clientId);
    if (alreadyQueued) {
      console.log(`[Queue] Skipping duplicate enqueue for "${client.clientId}" (${reason}) — already in queue.`);
      return false;
    }

    jobQueue.push({
      client,
      isRetry,
      enqueuedAt: new Date().toISOString(),
    });
    console.log(`[Queue] Enqueued "${client.clientId}" (reason=${reason}, queueSize=${jobQueue.length}).`);
    void processQueue();
    return true;
  }

  async function processQueue(): Promise<void> {
    if (isProcessingQueue) return;
    isProcessingQueue = true;

    try {
      while (jobQueue.length > 0) {
        const item = jobQueue.shift();
        if (!item) continue;

        const { client, isRetry } = item;
        const status = clientStatuses.get(client.clientId);
        currentJobClientId = client.clientId;
        currentJobStartedAt = Date.now();
        if (status) {
          status.lastRunAt = new Date().toISOString();
        }

        let result: JobRunResult | null = null;
        try {
          result = await runClientJob(client, {
            isRetry,
            onScheduleRetry: (retryClient) => {
              console.log(`[${retryClient.clientId}] Scheduling retry via queue in 1 hour...`);
              setTimeout(() => {
                enqueueClient(retryClient, true, 'retry');
              }, RETRY_DELAY_MS);
            },
          });

          if (status && result) {
            status.lastSuccessAt = new Date().toISOString();
            status.lastTitle = result.title;
            status.lastUrl = result.publishResult.url;
            status.lastError = undefined;
            status.consecutiveFailures = 0;
          }
        } catch (err: any) {
          if (status) {
            status.lastErrorAt = new Date().toISOString();
            status.lastError = err?.message || String(err);
            status.consecutiveFailures += 1;
          }
        } finally {
          currentJobClientId = null;
          currentJobStartedAt = null;
        }

        // Wait between direct deployments to protect Coolify server RAM.
        // Skip the 5-minute sleep if the completed job was a PR (no server build triggered).
        const needsCooldown = result?.publishResult.mode === 'direct';
        if (jobQueue.length > 0 && needsCooldown && QUEUE_DELAY_MS > 0) {
          console.log(
            `[Queue] Waiting ${Math.round(QUEUE_DELAY_MS / 1000)}s before next job to let Coolify build settle...`
          );
          await new Promise((resolve) => setTimeout(resolve, QUEUE_DELAY_MS));
        }
      }
    } finally {
      isProcessingQueue = false;
      currentJobClientId = null;
      currentJobStartedAt = null;
    }
  }

  // Schedule crons for all clients
  for (const client of clients) {
    if (!cron.validate(client.cronSchedule)) {
      console.error(`[${client.clientId}] Invalid cron schedule: ${client.cronSchedule}`);
      continue;
    }

    console.log(
      `[${client.clientId}] Scheduled (${getPublishMode(client)} mode) with cron: ${client.cronSchedule}`
    );

    cron.schedule(client.cronSchedule, () => {
      enqueueClient(client, false, 'cron');
    });
  }

  // Only run on startup if explicitly opted in (prevents spam bursts on container restarts!)
  if (process.env.RUN_ON_STARTUP === 'true') {
    console.log('--- RUN_ON_STARTUP=true: Enqueuing initial run for all clients ---');
    for (const client of clients) {
      enqueueClient(client, false, 'startup');
    }
  } else {
    console.log('RUN_ON_STARTUP is disabled (default). Waiting for scheduled cron jobs or manual triggers.');
  }

  // Watchdog interval: detects stuck jobs and triggers alert email
  setInterval(() => {
    if (isProcessingQueue && currentJobStartedAt && currentJobClientId) {
      const elapsedMs = Date.now() - currentJobStartedAt;
      if (elapsedMs > STUCK_THRESHOLD_MS && watchdogAlertSentForStartAt !== currentJobStartedAt) {
        watchdogAlertSentForStartAt = currentJobStartedAt;
        const stuckMinutes = Math.round(elapsedMs / 60_000);
        console.error(
          `[Watchdog] Queue appears stuck on "${currentJobClientId}" for ${stuckMinutes} min! Marking /health unhealthy.`
        );
        void sendWatchdogAlert(currentJobClientId, stuckMinutes);
      }
    }
  }, 60_000).unref();

  // HTTP server: real /health diagnostics + authenticated POST /trigger/:clientId
  const port = Number(process.env.PORT || '3000');
  const triggerSecret = process.env.TRIGGER_SECRET?.trim();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://localhost:${port}`);

    // Manual trigger endpoint: POST /trigger/:clientId
    if (req.method === 'POST' && reqUrl.pathname.startsWith('/trigger/')) {
      if (!triggerSecret) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Manual triggers disabled (set TRIGGER_SECRET env var to enable).' }));
        return;
      }

      const authHeader = req.headers.authorization || '';
      const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (provided !== triggerSecret) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const targetClientId = decodeURIComponent(reqUrl.pathname.replace('/trigger/', '')).trim();
      const targetClient = clients.find((c) => c.clientId === targetClientId);
      if (!targetClient) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unknown clientId: ${targetClientId}` }));
        return;
      }

      const enqueued = enqueueClient(targetClient, false, 'manual-http');
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: enqueued ? 'enqueued' : 'already_queued',
          clientId: targetClient.clientId,
          queueLength: jobQueue.length,
        })
      );
      return;
    }

    // Health check endpoint: GET / or GET /health
    const stuckMs = isProcessingQueue && currentJobStartedAt ? Date.now() - currentJobStartedAt : 0;
    const isStuck = stuckMs > STUCK_THRESHOLD_MS;

    const payload = {
      status: isStuck ? 'unhealthy_stuck_queue' : 'ok',
      startedAt,
      uptimeSeconds: Math.round(process.uptime()),
      queue: {
        isProcessing: isProcessingQueue,
        currentJobClientId,
        currentJobElapsedSeconds: currentJobStartedAt ? Math.round(stuckMs / 1000) : 0,
        pendingCount: jobQueue.length,
        pendingClients: jobQueue.map((j) => j.client.clientId),
      },
      clients: Array.from(clientStatuses.values()),
    };

    res.writeHead(isStuck ? 500 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload, null, 2));
  });

  server.listen(port, () => {
    console.log(`Health & control server listening on port ${port} (GET /health, POST /trigger/:clientId)`);
  });

  console.log('BROSYSTEMS SEO Content Engine v2 is running.');
}

bootstrap().catch((err) => {
  console.error('Fatal error during bootstrap:', err);
  process.exit(1);
});
