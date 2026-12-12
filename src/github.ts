import axios from 'axios';
import fs from 'fs/promises';
import path from 'path';
import { ClientConfig, GenerateResult, PublishedPostSummary } from './types';

const GITHUB_TIMEOUT_MS = 25_000;
const REPO_CACHE_PATH = path.resolve(process.cwd(), 'data', 'repo-cache.json');
const MAX_CONCURRENT_BLOB_FETCHES = 6;

interface CachedPostRecord {
  sha: string;
  post: PublishedPostSummary;
}

type RepoCacheStore = Record<string, Record<string, CachedPostRecord>>;

function getGithubHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github.v3+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

export function escapeYaml(value: string): string {
  return String(value || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Build YAML frontmatter compatible with BOTH:
 * - B2B (BROSYSTEMS-LANDING: updatedAt, excerpt, metaTitle, metaDescription, category, readTime, relatedSlugs, CTA)
 * - B2C (domkinazrabkupodgubalowka, mlynowka, willa-bielik, etc.: title, slug, date (ISO), description)
 *
 * IMPORTANT: Always emits BOTH `date` (ISO YYYY-MM-DD) and `description` even when `updatedAt`/`excerpt` exist,
 * preventing broken date sorting on B2C frontends.
 */
export function buildFrontmatter(article: GenerateResult): string {
  const lines: string[] = ['---'];

  lines.push(`title: "${escapeYaml(article.title)}"`);

  if (article.metaTitle) {
    lines.push(`metaTitle: "${escapeYaml(article.metaTitle)}"`);
  }

  const metaDesc = article.metaDescription || article.description;
  if (metaDesc) {
    lines.push(`metaDescription: "${escapeYaml(metaDesc)}"`);
  }

  const desc = article.description || article.metaDescription || article.excerpt;
  if (desc) {
    lines.push(`description: "${escapeYaml(desc)}"`);
  }

  lines.push(`slug: "${article.slug}"`);

  if (article.date) {
    lines.push(`date: "${escapeYaml(article.date)}"`);
  }

  if (article.updatedAt) {
    lines.push(`updatedAt: "${escapeYaml(article.updatedAt)}"`);
  }

  if (article.category) {
    lines.push(`category: "${escapeYaml(article.category)}"`);
  }

  if (article.readTime) {
    lines.push(`readTime: "${escapeYaml(article.readTime)}"`);
  }

  if (article.excerpt) {
    lines.push(`excerpt: "${escapeYaml(article.excerpt)}"`);
  }

  if (article.relatedSlugs && article.relatedSlugs.length > 0) {
    const cleanSlugs = Array.from(new Set(article.relatedSlugs.filter(s => /^[a-z0-9-]+$/.test(s))));
    if (cleanSlugs.length > 0) {
      lines.push(`relatedSlugs: [${cleanSlugs.map(s => `"${s}"`).join(', ')}]`);
    }
  }

  if (article.ctaTitle) {
    lines.push(`ctaTitle: "${escapeYaml(article.ctaTitle)}"`);
  }
  if (article.ctaDescription) {
    lines.push(`ctaDescription: "${escapeYaml(article.ctaDescription)}"`);
  }
  if (article.ctaLabel) {
    lines.push(`ctaLabel: "${escapeYaml(article.ctaLabel)}"`);
  }
  if (article.ctaHref) {
    lines.push(`ctaHref: "${escapeYaml(article.ctaHref)}"`);
  }

  lines.push('---');
  return lines.join('\n');
}

/**
 * Lightweight YAML frontmatter parser for reading existing markdown posts from client repos.
 */
export function parseSimpleFrontmatter(rawMarkdown: string, fallbackSlug: string): PublishedPostSummary {
  const match = rawMarkdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const data: Record<string, string> = {};

  if (match) {
    const lines = match[1].split(/\r?\n/);
    for (const line of lines) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).replace(/\\"/g, '"');
      }
      data[key] = val;
    }
  }

  return {
    slug: data.slug || fallbackSlug,
    title: data.title || fallbackSlug.replace(/-/g, ' '),
    date: data.date,
    updatedAt: data.updatedAt,
    category: data.category,
    description: data.description || data.metaDescription || data.excerpt,
  };
}

async function loadRepoCache(): Promise<RepoCacheStore> {
  try {
    const raw = await fs.readFile(REPO_CACHE_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveRepoCache(cache: RepoCacheStore): Promise<void> {
  try {
    await fs.mkdir(path.dirname(REPO_CACHE_PATH), { recursive: true });
    const tmpPath = `${REPO_CACHE_PATH}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(cache, null, 2), 'utf-8');
    await fs.rename(tmpPath, REPO_CACHE_PATH);
  } catch (err: any) {
    console.warn(`[GitHub Cache] Failed to save repo cache: ${err?.message || err}`);
  }
}

function parseSortableTimestamp(post: PublishedPostSummary): number {
  if (post.date) {
    const t = Date.parse(post.date);
    if (!Number.isNaN(t)) return t;
  }
  if (post.updatedAt) {
    const months: Record<string, number> = {
      stycznia: 0, lutego: 1, marca: 2, kwietnia: 3, maja: 4, czerwca: 5,
      lipca: 6, sierpnia: 7, września: 8, października: 9, listopada: 10, grudnia: 11,
      styczeń: 0, luty: 1, marzec: 2, kwiecień: 3, maj: 4, czerwiec: 5,
      lipiec: 6, sierpień: 7, wrzesień: 8, październik: 9, listopad: 10, grudzień: 11,
    };
    const parts = post.updatedAt.trim().split(/\s+/);
    if (parts.length === 3) {
      const day = parseInt(parts[0], 10);
      const month = months[parts[1].toLowerCase()];
      const year = parseInt(parts[2], 10);
      if (!Number.isNaN(day) && month !== undefined && !Number.isNaN(year)) {
        return new Date(year, month, day).getTime();
      }
    }
  }
  return 0;
}

/**
 * Fetch the real inventory of published blog posts directly from the client's GitHub repository.
 * Uses a local SHA cache (data/repo-cache.json) so unchanged blobs cost 0 extra GitHub API calls.
 * Always fails gracefully and returns [] if GitHub read is unavailable.
 */
export async function fetchExistingBlogPosts(client: ClientConfig): Promise<PublishedPostSummary[]> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.warn(`[${client.clientId}] GITHUB_TOKEN missing — skipping repo inventory sync.`);
    return [];
  }

  const folder = client.destinationFolder.replace(/^\/+|\/+$/g, '');
  const listUrl = `https://api.github.com/repos/${client.githubRepo}/contents/${folder}`;

  try {
    const listResp = await axios.get(listUrl, {
      headers: getGithubHeaders(token),
      timeout: GITHUB_TIMEOUT_MS,
    });

    if (!Array.isArray(listResp.data)) {
      return [];
    }

    const mdEntries: Array<{ name: string; sha: string; path: string }> = listResp.data
      .filter((entry: any) => entry?.type === 'file' && typeof entry?.name === 'string' && entry.name.endsWith('.md'))
      .map((entry: any) => ({ name: entry.name, sha: entry.sha, path: entry.path }));

    const cache = await loadRepoCache();
    const repoKey = `${client.githubRepo}:${folder}`;
    if (!cache[repoKey]) {
      cache[repoKey] = {};
    }

    const repoCache = cache[repoKey];
    const posts: PublishedPostSummary[] = [];
    const toFetch: Array<{ name: string; sha: string; path: string }> = [];

    for (const entry of mdEntries) {
      const cached = repoCache[entry.name];
      if (cached && cached.sha === entry.sha && cached.post) {
        posts.push({ ...cached.post, sha: entry.sha, fileName: entry.name });
      } else {
        toFetch.push(entry);
      }
    }

    // Fetch uncached blobs in bounded batches (protects rate limit & RAM)
    let fetchedCount = 0;
    for (let i = 0; i < toFetch.length; i += MAX_CONCURRENT_BLOB_FETCHES) {
      const batch = toFetch.slice(i, i + MAX_CONCURRENT_BLOB_FETCHES);
      const batchResults = await Promise.all(
        batch.map(async entry => {
          const fallbackSlug = entry.name.replace(/\.md$/, '');
          try {
            const blobUrl = `https://api.github.com/repos/${client.githubRepo}/git/blobs/${entry.sha}`;
            const blobResp = await axios.get(blobUrl, {
              headers: getGithubHeaders(token),
              timeout: GITHUB_TIMEOUT_MS,
            });
            const raw = Buffer.from(blobResp.data.content || '', 'base64').toString('utf-8');
            const parsed = parseSimpleFrontmatter(raw, fallbackSlug);
            parsed.sha = entry.sha;
            parsed.fileName = entry.name;
            repoCache[entry.name] = { sha: entry.sha, post: parsed };
            fetchedCount++;
            return parsed;
          } catch (blobErr: any) {
            console.warn(`[${client.clientId}] Could not fetch blob ${entry.name}: ${blobErr?.message || blobErr}`);
            return {
              slug: fallbackSlug,
              title: fallbackSlug.replace(/-/g, ' '),
              sha: entry.sha,
              fileName: entry.name,
            };
          }
        })
      );
      posts.push(...batchResults);
    }

    // Prune deleted files from cache
    const liveNames = new Set(mdEntries.map(e => e.name));
    for (const key of Object.keys(repoCache)) {
      if (!liveNames.has(key)) {
        delete repoCache[key];
      }
    }

    if (fetchedCount > 0) {
      await saveRepoCache(cache);
    }

    // Sort newest first so callers always see latest posts at index 0
    posts.sort((a, b) => parseSortableTimestamp(b) - parseSortableTimestamp(a));

    console.log(
      `[${client.clientId}] Repo inventory synced: ${posts.length} posts (${fetchedCount} fetched, ${posts.length - fetchedCount} cached).`
    );
    return posts;
  } catch (err: any) {
    console.warn(
      `[${client.clientId}] Repo inventory sync failed (${err?.response?.status || err?.code || err?.message}) — continuing with local history.`
    );
    return [];
  }
}

export function disambiguateSlug(baseSlug: string, existingSlugs: Set<string>, dateStr: string): string {
  const cleanBase = baseSlug
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || `artykul-${dateStr}`;

  if (!existingSlugs.has(cleanBase)) {
    return cleanBase;
  }

  const ym = dateStr.slice(0, 7).replace(/[^0-9-]/g, '');
  const withMonth = `${cleanBase}-${ym}`;
  if (!existingSlugs.has(withMonth)) {
    return withMonth;
  }

  for (let i = 2; i <= 50; i++) {
    const candidate = `${cleanBase}-${i}`;
    if (!existingSlugs.has(candidate)) {
      return candidate;
    }
  }

  return `${cleanBase}-${Date.now().toString(36)}`;
}

export async function publishToGithub(
  client: ClientConfig,
  article: GenerateResult,
  existingPosts: PublishedPostSummary[] = []
): Promise<string> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('Global GitHub token not found in environment variable: GITHUB_TOKEN');
  }

  const existingSlugs = new Set<string>();
  for (const post of existingPosts) {
    if (post.slug) existingSlugs.add(post.slug);
    if (post.fileName) existingSlugs.add(post.fileName.replace(/\.md$/, ''));
  }

  let slug = disambiguateSlug(article.slug, existingSlugs, article.date);
  article.slug = slug;

  const folder = client.destinationFolder.replace(/^\/+|\/+$/g, '');
  const commitMessage = `feat(seo): publish "${article.title.slice(0, 60)}"`;

  const attemptPut = async (targetSlug: string): Promise<void> => {
    article.slug = targetSlug;
    let fileContent = article.markdown_content;
    if (!fileContent.trim().startsWith('---')) {
      fileContent = `${buildFrontmatter(article)}\n\n${article.markdown_content}\n`;
    }
    const contentBase64 = Buffer.from(fileContent, 'utf-8').toString('base64');
    const filePath = `${folder}/${targetSlug}.md`;
    const url = `https://api.github.com/repos/${client.githubRepo}/contents/${filePath}`;

    await axios.put(
      url,
      {
        message: commitMessage,
        content: contentBase64,
      },
      {
        headers: getGithubHeaders(token),
        timeout: GITHUB_TIMEOUT_MS,
      }
    );
  };

  try {
    await attemptPut(slug);
  } catch (err: any) {
    // Handle race condition or uncached duplicate slug (GitHub returns 422 when file exists without sha)
    if (err?.response?.status === 422) {
      const fallbackSlug = `${slug}-${Date.now().toString(36).slice(-4)}`;
      console.warn(`[${client.clientId}] Slug "${slug}.md" already exists (HTTP 422). Retrying as "${fallbackSlug}.md"...`);
      slug = fallbackSlug;
      await attemptPut(fallbackSlug);
    } else {
      throw err;
    }
  }

  console.log(`[${client.clientId}] Successfully published article ${slug}.md to ${client.githubRepo}`);
  return slug;
}
