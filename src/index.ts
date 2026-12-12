import 'dotenv/config';
import cron from 'node-cron';
import http from 'http';
import { loadClients } from './config';
import { runClientJob } from './engine';
import { ClientConfig, ClientRuntimeStatus } from './types';

const QUEUE_COOLDOWN_MS = Number(process.env.QUEUE_COOLDOWN_MS || 5 * 60 * 1000);
const JOB_HARD_TIMEOUT_MS = Number(process.env.JOB_HARD_TIMEOUT_MS || 6 * 60 * 1000);

interface QueuedJob {
  client: ClientConfig;
  isRetry: boolean;
  enqueuedAt: string;
}

export class SerializedJobQueue {
  private queue: QueuedJob[] = [];
  private isProcessing = false;
  private activeClientId: string | null = null;
  private readonly cooldownMs: number;
  private readonly jobTimeoutMs: number;
  private readonly executor: (job: QueuedJob) => Promise<void>;

  constructor(
    executor: (job: QueuedJob) => Promise<void>,
    options?: { cooldownMs?: number; jobTimeoutMs?: number }
  ) {
    this.executor = executor;
    this.cooldownMs = options?.cooldownMs ?? QUEUE_COOLDOWN_MS;
    this.jobTimeoutMs = options?.jobTimeoutMs ?? JOB_HARD_TIMEOUT_MS;
  }

  enqueue(client: ClientConfig, isRetry: boolean = false): boolean {
    // Deduplicate: never stack duplicate pending/running jobs for the same client
    const alreadyQueued =
      this.activeClientId === client.clientId ||
      this.queue.some(j => j.client.clientId === client.clientId);

    if (alreadyQueued) {
      console.log(`[Queue] Skipping duplicate enqueue for "${client.clientId}" (already active or queued).`);
      return false;
    }

    this.queue.push({
      client,
      isRetry,
      enqueuedAt: new Date().toISOString(),
    });
    console.log(`[Queue] Enqueued "${client.clientId}" (retry=${isRetry}). Queue length: ${this.queue.length}`);
    void this.process();
    return true;
  }

  getSnapshot() {
    return {
      isProcessing: this.isProcessing,
      activeClientId: this.activeClientId,
      pendingCount: this.queue.length,
      pendingClients: this.queue.map(q => ({
        clientId: q.client.clientId,
        isRetry: q.isRetry,
        enqueuedAt: q.enqueuedAt,
      })),
    };
  }

  private async runWithTimeout(job: QueuedJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.executor(job),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `Job for "${job.client.clientId}" exceeded hard timeout (${Math.round(this.jobTimeoutMs / 1000)}s)`
              )
            );
          }, this.jobTimeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async process(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift();
        if (!job) continue;

        this.activeClientId = job.client.clientId;
        try {
          await this.runWithTimeout(job);
        } catch (err) {
          console.error(`[Queue] Unhandled error or timeout for "${job.client.clientId}":`, err);
        } finally {
          this.activeClientId = null;
        }

        if (this.queue.length > 0 && this.cooldownMs > 0) {
          console.log(
            `[Queue] Waiting ${Math.round(this.cooldownMs / 1000)}s before starting next job (RAM protection for Coolify)...`
          );
          await new Promise(resolve => setTimeout(resolve, this.cooldownMs));
        }
      }
    } finally {
      // Guaranteed unlock — queue can NEVER deadlock even on unexpected errors
      this.activeClientId = null;
      this.isProcessing = false;
    }
  }
}

async function bootstrap() {
  const startedAt = new Date().toISOString();
  console.log('Starting BROSYSTEMS AI SEO Content Engine v2.0...');

  const clients = await loadClients();
  if (clients.length === 0) {
    console.warn('No clients found in config/clients.json. Exiting.');
    process.exit(1);
  }

  console.log(`Loaded ${clients.length} clients from config.`);

  const statusMap = new Map<string, ClientRuntimeStatus>();
  for (const client of clients) {
    statusMap.set(client.clientId, {
      clientId: client.clientId,
      cronSchedule: client.cronSchedule,
      consecutiveFailures: 0,
    });
  }

  const jobQueue = new SerializedJobQueue(async ({ client, isRetry }) => {
    await runClientJob(client, {
      isRetry,
      statusMap,
      onScheduleRetry: retryClient => {
        jobQueue.enqueue(retryClient, true);
      },
    });
  });

  for (const client of clients) {
    if (!cron.validate(client.cronSchedule)) {
      console.error(`[${client.clientId}] Invalid cron schedule: ${client.cronSchedule}`);
      continue;
    }

    console.log(`[${client.clientId}] Scheduled with cron: "${client.cronSchedule}" (repo: ${client.githubRepo})`);
    cron.schedule(client.cronSchedule, () => {
      console.log(`[${client.clientId}] Cron triggered.`);
      jobQueue.enqueue(client, false);
    });
  }

  // Startup run is now strictly OPT-IN to prevent RAM storms & duplicate publishing on container restarts
  if (process.env.RUN_ON_STARTUP === 'true') {
    console.log('RUN_ON_STARTUP=true detected — enqueueing initial startup run for all clients.');
    for (const client of clients) {
      jobQueue.enqueue(client, false);
    }
  } else {
    console.log('Startup auto-run disabled (set RUN_ON_STARTUP=true to enable). Waiting for cron schedules.');
  }

  const port = Number(process.env.PORT || 3000);
  const adminToken = process.env.ADMIN_TOKEN;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://localhost:${port}`);

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK');
      return;
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify(
          {
            service: 'brosystems-blog-gen',
            version: '2.0.0',
            startedAt,
            uptimeSeconds: Math.round(process.uptime()),
            hasOpenAIKey: Boolean(process.env.OPENAI_API_KEY),
            hasGithubToken: Boolean(process.env.GITHUB_TOKEN),
            hasCoolifyToken: Boolean(process.env.COOLIFY_API_TOKEN),
            queue: jobQueue.getSnapshot(),
            clients: Array.from(statusMap.values()),
          },
          null,
          2
        )
      );
      return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/trigger/')) {
      if (adminToken) {
        const auth = req.headers.authorization || '';
        if (auth !== `Bearer ${adminToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }

      const clientId = decodeURIComponent(url.pathname.slice('/trigger/'.length));
      const client = clients.find(c => c.clientId === clientId);
      if (!client) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unknown clientId: ${clientId}` }));
        return;
      }

      const enqueued = jobQueue.enqueue(client, false);
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          clientId,
          enqueued,
          queue: jobQueue.getSnapshot(),
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.listen(port, () => {
    console.log(`Health & diagnostics server listening on port ${port} (/health, /status, POST /trigger/:clientId)`);
  });

  console.log('BROSYSTEMS AI SEO Content Engine v2.0 is running.');
}

// Only bootstrap when executed directly (allows importing SerializedJobQueue in unit tests)
if (require.main === module) {
  bootstrap().catch(err => {
    console.error('Fatal error during bootstrap:', err);
    process.exit(1);
  });
}
