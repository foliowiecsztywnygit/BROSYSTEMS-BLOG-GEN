import axios, { AxiosInstance } from 'axios';
import fs from 'fs/promises';
import path from 'path';
import { ClientConfig, getPublishMode, isB2BClient, PublishMode } from './config';

export interface GeneratedArticle {
  title: string;
  description: string;
  date: string;
  slug: string;
  markdown_content: string;
  // Extended frontmatter fields (B2B + B2C)
  metaTitle?: string;
  metaDescription?: string;
  category?: string;
  readTime?: string;
  updatedAt?: string;
  excerpt?: string;
  relatedSlugs?: string[];
  ctaTitle?: string;
  ctaDescription?: string;
  ctaLabel?: string;
  ctaHref?: string;
}

export interface ExistingArticle {
  slug: string;
  title: string;
  category?: string;
  date?: string;
  path: string;
  sha?: string;
}

export interface PublishResult {
  mode: PublishMode;
  slug: string;
  filePath: string;
  url: string;
  branch?: string;
  prNumber?: number;
}

export interface PrMetadata {
  topicId: string;
  pillar: string;
  primaryKeyword: string;
  wordCount: number;
  warnings: string[];
  sources: string[];
  internalLinksVerified: string[];
}

interface RepoCacheEntry {
  sha: string;
  article: ExistingArticle;
}

type RepoCache = Record<string, Record<string, RepoCacheEntry>>;

const REPO_CACHE_PATH = path.resolve(process.cwd(), 'data', 'repo-cache.json');
const GITHUB_TIMEOUT_MS = 30_000;

function createGithubClient(): AxiosInstance {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('Global GitHub token not found in environment variable: GITHUB_TOKEN');
  }

  return axios.create({
    baseURL: 'https://api.github.com',
    timeout: GITHUB_TIMEOUT_MS,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github.v3+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
}

async function loadRepoCache(): Promise<RepoCache> {
  try {
    const raw = await fs.readFile(REPO_CACHE_PATH, 'utf-8');
    return JSON.parse(raw) as RepoCache;
  } catch {
    return {};
  }
}

async function saveRepoCache(cache: RepoCache): Promise<void> {
  try {
    await fs.mkdir(path.dirname(REPO_CACHE_PATH), { recursive: true });
    const tmp = `${REPO_CACHE_PATH}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(cache, null, 2), 'utf-8');
    await fs.rename(tmp, REPO_CACHE_PATH);
  } catch (err: any) {
    console.warn(`[GitHub] Could not save repo cache: ${err?.message || err}`);
  }
}

export function parseFrontmatterMeta(rawContent: string, fallbackSlug: string): {
  title: string;
  slug: string;
  category?: string;
  date?: string;
} {
  const fmMatch = rawContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  let title = fallbackSlug.replace(/-/g, ' ');
  let slug = fallbackSlug;
  let category: string | undefined;
  let date: string | undefined;

  if (fmMatch) {
    const lines = fmMatch[1].split(/\r?\n/);
    for (const line of lines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).trim();
      const value = line
        .slice(colonIdx + 1)
        .trim()
        .replace(/^["']|["']$/g, '')
        .replace(/\\"/g, '"');
      if (!value) continue;

      if (key === 'title') title = value;
      else if (key === 'slug') slug = value;
      else if (key === 'category') category = value;
      else if (key === 'date' || key === 'updatedAt') {
        if (!date || key === 'date') date = value;
      }
    }
  }

  return { title, slug, category, date };
}

/**
 * Fetches existing blog posts directly from the client's GitHub repository.
 * Uses a SHA-keyed local cache so only new or modified files require extra content fetches.
 */
export async function fetchExistingArticles(client: ClientConfig): Promise<ExistingArticle[]> {
  if (!process.env.GITHUB_TOKEN) {
    console.warn(`[GitHub] GITHUB_TOKEN missing — skipping remote repo sync for ${client.clientId}.`);
    return [];
  }

  const gh = createGithubClient();
  const folder = client.destinationFolder.replace(/^\/+|\/+$/g, '');
  const cache = await loadRepoCache();
  const repoCache = cache[client.githubRepo] || {};

  try {
    const { data } = await gh.get(`/repos/${client.githubRepo}/contents/${folder}`);
    if (!Array.isArray(data)) {
      return [];
    }

    const mdFiles = data.filter(
      (item: any) => item.type === 'file' && typeof item.name === 'string' && item.name.endsWith('.md')
    );

    const articles: ExistingArticle[] = [];
    let fetchedCount = 0;
    const MAX_FETCH_PER_RUN = 35; // keep first cold run fast and safe on rate limits

    // Sort newest/last first if needed; fetch uncached files up to cap
    for (const file of mdFiles) {
      const fallbackSlug = file.name.replace(/\.md$/i, '');
      const cached = repoCache[file.path];

      if (cached && cached.sha === file.sha) {
        articles.push(cached.article);
        continue;
      }

      if (fetchedCount < MAX_FETCH_PER_RUN) {
        try {
          const fileResp = await gh.get(`/repos/${client.githubRepo}/contents/${file.path}`);
          const encoded = fileResp.data?.content || '';
          const decoded = Buffer.from(encoded, 'base64').toString('utf-8');
          const meta = parseFrontmatterMeta(decoded, fallbackSlug);
          const entry: ExistingArticle = {
            slug: meta.slug || fallbackSlug,
            title: meta.title,
            category: meta.category,
            date: meta.date,
            path: file.path,
            sha: file.sha,
          };
          repoCache[file.path] = { sha: file.sha, article: entry };
          articles.push(entry);
          fetchedCount++;
        } catch (fileErr: any) {
          console.warn(`[GitHub] Could not read ${file.path}: ${fileErr?.message || fileErr}`);
          articles.push({
            slug: fallbackSlug,
            title: fallbackSlug.replace(/-/g, ' '),
            path: file.path,
            sha: file.sha,
          });
        }
      } else {
        // Fallback metadata from filename until next run fills cache
        articles.push({
          slug: fallbackSlug,
          title: fallbackSlug.replace(/-/g, ' '),
          path: file.path,
          sha: file.sha,
        });
      }
    }

    // Prune deleted files from cache
    const livePaths = new Set(mdFiles.map((f: any) => f.path));
    for (const cachedPath of Object.keys(repoCache)) {
      if (!livePaths.has(cachedPath)) {
        delete repoCache[cachedPath];
      }
    }

    cache[client.githubRepo] = repoCache;
    await saveRepoCache(cache);

    console.log(
      `[GitHub] Synced ${articles.length} existing posts from ${client.githubRepo}/${folder} (${fetchedCount} fetched fresh).`
    );
    return articles;
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 404) {
      console.log(`[GitHub] Folder ${folder} does not exist yet in ${client.githubRepo}.`);
      return [];
    }
    if (status === 401 || status === 403) {
      throw new Error(
        `GitHub authentication/permission error (HTTP ${status}) on ${client.githubRepo}: ${
          err?.response?.data?.message || err?.message
        }. Aborting BEFORE OpenAI call to avoid wasting API credits.`
      );
    }
    console.warn(`[GitHub] Failed to fetch existing posts from ${client.githubRepo}: ${err?.message || err}`);
    return [];
  }
}

export function escapeYaml(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
}

/**
 * Build YAML frontmatter compatible with BOTH B2B (BROSYSTEMS) and B2C client parsers.
 * Emits both `date` (ISO YYYY-MM-DD) and `updatedAt` (Polish human date),
 * and both `description` and `excerpt` so every frontend parser finds what it expects.
 */
export function buildFrontmatter(article: GeneratedArticle, isB2B: boolean): string {
  const lines: string[] = ['---'];

  lines.push(`title: "${escapeYaml(article.title)}"`);

  if (article.metaTitle) {
    lines.push(`metaTitle: "${escapeYaml(article.metaTitle)}"`);
  }

  const desc = article.metaDescription || article.description || article.excerpt || '';
  if (isB2B && desc) {
    lines.push(`metaDescription: "${escapeYaml(desc)}"`);
  }

  if (desc) {
    lines.push(`description: "${escapeYaml(desc)}"`);
  }

  lines.push(`slug: "${article.slug}"`);

  if (article.category) {
    lines.push(`category: "${escapeYaml(article.category)}"`);
  }

  if (article.readTime) {
    lines.push(`readTime: "${escapeYaml(article.readTime)}"`);
  }

  if (article.date) {
    lines.push(`date: "${escapeYaml(article.date)}"`);
  }

  if (article.updatedAt) {
    lines.push(`updatedAt: "${escapeYaml(article.updatedAt)}"`);
  }

  if (article.excerpt) {
    lines.push(`excerpt: "${escapeYaml(article.excerpt)}"`);
  }

  if (article.relatedSlugs && article.relatedSlugs.length > 0) {
    lines.push(`relatedSlugs: [${article.relatedSlugs.map((s) => `"${escapeYaml(s)}"`).join(', ')}]`);
  }

  if (isB2B) {
    if (article.ctaTitle) lines.push(`ctaTitle: "${escapeYaml(article.ctaTitle)}"`);
    if (article.ctaDescription) lines.push(`ctaDescription: "${escapeYaml(article.ctaDescription)}"`);
    if (article.ctaLabel) lines.push(`ctaLabel: "${escapeYaml(article.ctaLabel)}"`);
    if (article.ctaHref) lines.push(`ctaHref: "${escapeYaml(article.ctaHref)}"`);
  }

  lines.push('---');
  return lines.join('\n');
}

export function ensureUniqueSlug(desiredSlug: string, existingArticles: ExistingArticle[]): string {
  const existingSlugs = new Set(existingArticles.map((a) => a.slug.toLowerCase()));
  const existingFileBasenames = new Set(
    existingArticles.map((a) => path.basename(a.path, '.md').toLowerCase())
  );

  const isTaken = (s: string) => existingSlugs.has(s.toLowerCase()) || existingFileBasenames.has(s.toLowerCase());

  if (!isTaken(desiredSlug)) {
    return desiredSlug;
  }

  const year = new Date().getFullYear();
  const withYear = `${desiredSlug}-${year}`;
  if (!isTaken(withYear)) {
    return withYear;
  }

  for (let i = 2; i <= 20; i++) {
    const candidate = `${desiredSlug}-${i}`;
    if (!isTaken(candidate)) {
      return candidate;
    }
  }

  return `${desiredSlug}-${Date.now().toString().slice(-4)}`;
}

async function getDefaultBranchAndSha(
  gh: AxiosInstance,
  repo: string
): Promise<{ defaultBranch: string; headSha: string }> {
  const repoResp = await gh.get(`/repos/${repo}`);
  const defaultBranch = repoResp.data?.default_branch || 'main';
  const refResp = await gh.get(`/repos/${repo}/git/ref/heads/${defaultBranch}`);
  const headSha = refResp.data?.object?.sha;
  if (!headSha) {
    throw new Error(`Could not resolve HEAD SHA for ${repo}@${defaultBranch}`);
  }
  return { defaultBranch, headSha };
}

function buildPrBody(article: GeneratedArticle, prMeta?: PrMetadata): string {
  const lines: string[] = [
    '## Nowy artykuł SEO do akceptacji',
    '',
    `- **Tytuł:** ${article.title}`,
    `- **Meta title:** ${article.metaTitle || article.title}`,
    `- **Slug:** \`${article.slug}\``,
    `- **Kategoria:** ${article.category || 'brak'}`,
    `- **Data:** ${article.date}`,
  ];

  if (prMeta) {
    lines.push(
      `- **Temat z backlogu:** \`${prMeta.topicId}\` (filar: \`${prMeta.pillar}\`)`,
      `- **Główna fraza SEO:** \`${prMeta.primaryKeyword}\``,
      `- **Długość:** ${prMeta.wordCount} słów`,
      ''
    );

    if (prMeta.internalLinksVerified.length > 0) {
      lines.push('### Zweryfikowane linki wewnętrzne');
      for (const link of prMeta.internalLinksVerified) {
        lines.push(`- \`${link}\``);
      }
      lines.push('');
    }

    if (prMeta.warnings.length > 0) {
      lines.push('### Ostrzeżenia Quality Gate (do szybkiego sprawdzenia)');
      for (const w of prMeta.warnings) {
        lines.push(`- ⚠️ ${w}`);
      }
      lines.push('');
    } else {
      lines.push('### Quality Gate', '- ✅ Wszystkie automatyczne kontrole przeszły bez ostrzeżeń.', '');
    }

    if (prMeta.sources.length > 0) {
      lines.push('### Źródła zweryfikowane przez Web Search');
      for (const src of prMeta.sources.slice(0, 10)) {
        lines.push(`- ${src}`);
      }
      lines.push('');
    }
  }

  lines.push(
    '---',
    '_Po zmergowaniu tego PR Coolify automatycznie wdroży artykuł na produkcję._'
  );

  return lines.join('\n');
}

export async function publishToGithub(
  client: ClientConfig,
  article: GeneratedArticle,
  existingArticles: ExistingArticle[] = [],
  prMeta?: PrMetadata
): Promise<PublishResult> {
  const gh = createGithubClient();
  const isB2B = isB2BClient(client);
  const mode = getPublishMode(client);

  // Deduplicate slug to avoid GitHub HTTP 422
  const uniqueSlug = ensureUniqueSlug(article.slug, existingArticles);
  if (uniqueSlug !== article.slug) {
    console.warn(`[GitHub] Slug "${article.slug}" already exists in ${client.githubRepo}, using "${uniqueSlug}".`);
    article.slug = uniqueSlug;
  }

  let fileContent = article.markdown_content;
  if (!fileContent.trim().startsWith('---')) {
    fileContent = `${buildFrontmatter(article, isB2B)}\n${article.markdown_content}\n`;
  }

  const contentBase64 = Buffer.from(fileContent, 'utf-8').toString('base64');
  const folder = client.destinationFolder.replace(/^\/+|\/+$/g, '');
  const filePath = `${folder}/${article.slug}.md`;
  const commitMessage = `feat(blog): add SEO article "${article.slug}"`;

  if (mode === 'pr') {
    const { defaultBranch, headSha } = await getDefaultBranchAndSha(gh, client.githubRepo);
    const branchBase = `blog/${article.date}-${article.slug}`.slice(0, 80).replace(/-+$/, '');
    let branchName = branchBase;

    // Create branch (add random suffix if branch already exists)
    try {
      await gh.post(`/repos/${client.githubRepo}/git/refs`, {
        ref: `refs/heads/${branchName}`,
        sha: headSha,
      });
    } catch (branchErr: any) {
      if (branchErr?.response?.status === 422) {
        branchName = `${branchBase}-${Date.now().toString().slice(-4)}`;
        await gh.post(`/repos/${client.githubRepo}/git/refs`, {
          ref: `refs/heads/${branchName}`,
          sha: headSha,
        });
      } else {
        throw branchErr;
      }
    }

    // Commit file to branch
    await gh.put(`/repos/${client.githubRepo}/contents/${filePath}`, {
      message: commitMessage,
      content: contentBase64,
      branch: branchName,
    });

    // Open Pull Request
    const prResp = await gh.post(`/repos/${client.githubRepo}/pulls`, {
      title: `feat(blog): ${article.title}`,
      head: branchName,
      base: defaultBranch,
      body: buildPrBody(article, prMeta),
    });

    const prUrl = prResp.data?.html_url || `https://github.com/${client.githubRepo}/pulls`;
    const prNumber = prResp.data?.number;

    console.log(
      `[${client.clientId}] Opened PR #${prNumber} for "${article.slug}.md" on ${client.githubRepo}: ${prUrl}`
    );

    return {
      mode: 'pr',
      slug: article.slug,
      filePath,
      url: prUrl,
      branch: branchName,
      prNumber,
    };
  }

  // Direct publish mode (B2C)
  const putResp = await gh.put(`/repos/${client.githubRepo}/contents/${filePath}`, {
    message: commitMessage,
    content: contentBase64,
  });

  const htmlUrl =
    putResp.data?.content?.html_url || `https://github.com/${client.githubRepo}/blob/main/${filePath}`;

  console.log(`[${client.clientId}] Directly published "${article.slug}.md" to ${client.githubRepo}`);

  return {
    mode: 'direct',
    slug: article.slug,
    filePath,
    url: htmlUrl,
  };
}
