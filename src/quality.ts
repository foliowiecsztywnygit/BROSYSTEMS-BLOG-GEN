import { ClientConfig, isB2BClient } from './config';
import { ExistingArticle, GeneratedArticle } from './github';
import { computeTokenSimilarity, TopicBrief } from './topics';

export interface QualityReport {
  passed: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    wordCount: number;
    h2Count: number;
    internalLinksVerified: string[];
    maxTitleSimilarity: number;
    closestExistingTitle?: string;
  };
}

export const B2B_VALID_CATEGORIES = [
  'Zarabianie na wynajmie',
  'Marketing obiektów',
  'Technologia',
  'Porady biznesowe',
  'Sezon i strategia',
  'Prawo i formalności',
];

export const B2C_VALID_CATEGORIES = [
  'Przewodnik po okolicy',
  'Atrakcje i szlaki',
  'Praktyczne porady',
  'Zima w górach',
  'Kuchnia i tradycja',
];

const AI_SLOP_PHRASES = [
  'w dzisiejszym zabieganym świecie',
  'w dzisiejszych czasach',
  'w dobie pośpiechu',
  'w dobie cyfryzacji',
  'każdy z nas marzy o ucieczce',
  'oaza spokoju',
  'oaza ciszy',
  'oaza relaksu',
  'z dala od zgiełku',
  'magiczne miejsce',
  'magiczny zakątek',
  'magiczna atmosfera',
  'miejsce z duszą',
  'raj dla miłośników',
  'niezapomniane wrażenia',
  'niezapomniane chwile',
  'zapierające dech w piersiach',
  'perła regionu',
  'perła tatr',
  'klejnot w koronie',
  'skradnie twoje serce',
  'idealne miejsce na wypoczynek',
  'doskonała baza wypadowa',
  'zanurz się w',
  'harmonijne połączenie tradycji i nowoczesności',
  'nie jest tajemnicą, że',
  'kluczem do sukcesu jest',
  'dane nie kłamią',
  'matematyka nie kłamie',
];

// Detects fabricated case studies and fake interviews in B2B articles
const FAKE_PERSONA_PATTERNS: RegExp[] = [
  /\bjak\s+[A-ZŁŚĆŻŹŃ][a-złśćżźń]{2,14}\s+z\s+[A-ZŁŚĆŻŹŃ][a-złśćżźń]{2,}/i,
  /\brozmowa\s+z\s+[A-ZŁŚĆŻŹŃ][a-złśćżźń]{2,14}\b/i,
  /\bwywiad\s*:/i,
  /\bna\s+przykładzie\s+[A-ZŁŚĆŻŹŃ][a-złśćżźń]{2,14}\s+z\s+/i,
  /\bhistoria\s+[A-ZŁŚĆŻŹŃ][a-złśćżźń]{2,14}\s*:/i,
  /\bprawdziwe\s+liczby\s+na\s+przykładzie\b/i,
  /\bcase\s+study\s+właściciela\s+z\s+/i,
];

// Detects raw uninflected keyword stuffing observed in old generated posts
const RAW_KEYWORD_STUFFING_PATTERNS: RegExp[] = [
  /\bgoogle moja firma hotel\b/i,
  /\bwizytówk[aię]\s+google\s+pensjonat\b/i,
  /\bopinie\s+google\s+noclegi\b/i,
  /\bsystem\s+rezerwacji\s+koszt\b/i,
  /\bstrona\s+pensjonatu\s+treść\b/i,
];

const PLACEHOLDER_PATTERNS: RegExp[] = [
  /\[Tekst zachęty do działania[^\]]*\]/gi,
  /\[Twoje dynamiczne[^\]]*\]/gi,
  /\[Twoje perswazyjne[^\]]*\]/gi,
  /\[\[?CTA\]?\]/gi,
  /\[\[?Link\]?\]/gi,
  /\[\[?Tw[oó]j tekst\]?\]/gi,
  /slug-istniejacego/gi,
  /twoj-slug/gi,
];

export function sanitizeSlug(rawSlug: string): string {
  return rawSlug
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 75);
}

function normalizeCategory(rawCategory: string | undefined, isB2B: boolean, fallbackCategory: string): string {
  const allowed = isB2B ? B2B_VALID_CATEGORIES : B2C_VALID_CATEGORIES;
  if (!rawCategory) return fallbackCategory;

  // Handle pipe-separated output bug ("Przewodnik po okolicy | Atrakcje i szlaki")
  const firstPart = rawCategory.split('|')[0].trim();
  const exact = allowed.find((c) => c.toLowerCase() === firstPart.toLowerCase());
  if (exact) return exact;

  return fallbackCategory;
}

export function sanitizeArticle(
  article: GeneratedArticle,
  client: ClientConfig,
  topic: TopicBrief,
  existingArticles: ExistingArticle[]
): GeneratedArticle {
  const isB2B = isB2BClient(client);
  let content = (article.markdown_content || '').trim();

  // 1. Strip accidental markdown code fences
  content = content.replace(/^```(?:markdown)?\s*\r?\n?/i, '').replace(/\r?\n?```\s*$/i, '');

  // 2. Strip accidental YAML frontmatter inside body
  content = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

  // 3. Strip leading H1 heading
  content = content.replace(/^#\s+[^\r\n]+\r?\n+/, '');

  // 4. Legacy agency branding cleanup
  content = content.replace(/Webbroskidev/gi, 'BROSYSTEMS');
  if (article.title) article.title = article.title.replace(/Webbroskidev/gi, 'BROSYSTEMS').trim();
  if (article.metaTitle) article.metaTitle = article.metaTitle.replace(/Webbroskidev/gi, 'BROSYSTEMS').trim();
  if (article.ctaTitle) article.ctaTitle = article.ctaTitle.replace(/Webbroskidev/gi, 'BROSYSTEMS').trim();
  if (article.ctaDescription) article.ctaDescription = article.ctaDescription.replace(/Webbroskidev/gi, 'BROSYSTEMS').trim();

  // 5. Fix B2B metaTitle overly long legacy suffix
  if (isB2B && article.metaTitle) {
    article.metaTitle = article.metaTitle.replace(/\s*\|\s*BROSYSTEMS\s*-\s*Krzysztof Żebrowski/gi, ' | BROSYSTEMS');
  }

  // 6. Sanitize placeholder CTAs
  const defaultCta = `**[Sprawdź, jak budujemy szybkie strony z rezerwacjami bezpośrednimi →](/oferta)**`;
  for (const pattern of [
    /\*\*\[Tekst zachęty do działania[^\]]*\]\(\/oferta\)\*\*/gi,
    /\*\*\[Twoje dynamiczne[^\]]*\]\(\/oferta\)\*\*/gi,
    /\*\*\[Twoje perswazyjne[^\]]*\]\(\/oferta\)\*\*/gi,
    /\*\*\[\[?CTA\]?\]\(\/oferta\)\*\*/gi,
    /\*\*\[\[?Link\]?\]\(\/oferta\)\*\*/gi,
  ]) {
    content = content.replace(pattern, defaultCta);
  }

  // 7. Normalize category so pipe-separated strings can never slip through
  article.category = normalizeCategory(article.category, isB2B, topic.category);

  // 8. Sanitize slug
  article.slug = sanitizeSlug(article.slug || article.title || topic.id);

  // 9. Verify & prune non-existent internal blog links in body and relatedSlugs
  const validSlugs = new Set(existingArticles.map((a) => a.slug.toLowerCase()));
  const blogBase = (client.blogBasePath || '/blog').replace(/\/+$/, '');

  if (Array.isArray(article.relatedSlugs)) {
    article.relatedSlugs = Array.from(
      new Set(
        article.relatedSlugs
          .map((s) => sanitizeSlug(String(s || '')))
          .filter((s) => s && s !== article.slug && validSlugs.has(s))
      )
    ).slice(0, 3);
  } else {
    article.relatedSlugs = [];
  }

  // Replace any hallucinated /blog/<nonexistent-slug> link with its anchor text only
  const blogLinkRegex = new RegExp(`\\[([^\\]]+)\\]\\(${blogBase.replace('/', '\\/')}\\/([a-z0-9-]+)\\/?\\)`, 'gi');
  content = content.replace(blogLinkRegex, (fullMatch, anchorText, linkedSlug) => {
    if (validSlugs.has(String(linkedSlug).toLowerCase())) {
      return fullMatch;
    }
    console.warn(`[Sanitizer] Removed hallucinated internal link to ${blogBase}/${linkedSlug}`);
    return anchorText;
  });

  // 10. Ensure proper author / host ending
  if (isB2B) {
    if (!/\[[^\]]+\]\(\/oferta\)/.test(content)) {
      content = `${content.trim()}\n\n${defaultCta}`;
    }
    if (!/\*Autor:\s*Krzysztof Żebrowski\*/i.test(content)) {
      content = `${content.trim()}\n\n*Autor: Krzysztof Żebrowski*`;
    }
  } else {
    if (!/\*Gospodarze?[^*]*\*/i.test(content)) {
      content = `${content.trim()}\n\n*Gospodarze — ${client.clientName}*`;
    }
  }

  // 11. Ensure clean blank lines around GFM tables
  content = content.replace(/([^\n])\r?\n(\|.+?\|[\r\t ]*\r?\n\|[-: |]+?\|)/g, '$1\n\n$2');
  content = content.replace(/(\|.+?\|)\r?\n([^\r\n|])/g, '$1\n\n$2');

  // 12. Ensure consistent description/metaDescription/excerpt + readTime
  const wordCount = countWords(content);
  const readMinutes = Math.max(4, Math.ceil(wordCount / 200));
  article.readTime = `${readMinutes} min`;

  if (!article.description && article.metaDescription) {
    article.description = article.metaDescription;
  }
  if (!article.metaDescription && article.description) {
    article.metaDescription = article.description;
  }
  if (!article.excerpt && article.description) {
    article.excerpt = article.description;
  }

  article.markdown_content = content.trim();
  return article;
}

export function countWords(markdown: string): number {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|[\]()]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0).length;
}

export function validateArticle(
  article: GeneratedArticle,
  client: ClientConfig,
  topic: TopicBrief,
  existingArticles: ExistingArticle[]
): QualityReport {
  const isB2B = isB2BClient(client);
  const errors: string[] = [];
  const warnings: string[] = [];
  const content = article.markdown_content || '';
  const lowerContent = content.toLowerCase();
  const lowerTitle = (article.title || '').toLowerCase();
  const fullText = `${article.title || ''}\n${article.excerpt || ''}\n${content}`;
  const fullLower = fullText.toLowerCase();

  // 1. Word count
  const wordCount = countWords(content);
  const minRequired = Math.max(isB2B ? 950 : 750, Math.floor((topic.minWords || 900) * 0.85));
  if (wordCount < minRequired) {
    errors.push(`Artykuł jest za krótki: ${wordCount} słów (minimum: ${minRequired}).`);
  }

  // 2. Headings & structure
  const h1Matches = content.match(/^#\s+.+$/gm);
  if (h1Matches && h1Matches.length > 0) {
    errors.push('Wykryto nagłówek H1 (#) wewnątrz markdown_content — dozwolone są tylko H2 (##) i H3 (###).');
  }

  const h2Matches = content.match(/^##\s+.+$/gm) || [];
  if (h2Matches.length < 4) {
    errors.push(`Za mało sekcji H2 (##): ${h2Matches.length} (minimum 4).`);
  }

  // Raw HTML check
  if (/<(?:div|span|p|br|a|button|table|tr|td|h1|h2|h3)\b/i.test(content)) {
    errors.push('Wykryto surowe tagi HTML w treści Markdown.');
  }

  // 3. Title & Meta validation
  if (!article.title || article.title.length < 15) {
    errors.push('Brak poprawnego tytułu artykułu.');
  } else if (article.title.length > 95) {
    warnings.push(`Tytuł jest dość długi (${article.title.length} znaków).`);
  }

  if (isB2B && article.metaTitle) {
    if (article.metaTitle.length > 72) {
      errors.push(`metaTitle jest za długi (${article.metaTitle.length} znaków, maks. 65-70).`);
    } else if (article.metaTitle.length > 62) {
      warnings.push(`metaTitle ma ${article.metaTitle.length} znaków (optymalnie <= 60).`);
    }
  }

  const metaDesc = article.metaDescription || article.description || '';
  if (metaDesc.length < 60) {
    warnings.push(`Opis meta jest krótki (${metaDesc.length} znaków).`);
  } else if (metaDesc.length > 175) {
    warnings.push(`Opis meta przekracza 160 znaków (${metaDesc.length} znaków).`);
  }

  // 4. Placeholder check
  for (const pattern of PLACEHOLDER_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(fullText)) {
      errors.push(`Wykryto nieuzupełniony placeholder w treści (${pattern.source}).`);
    }
  }

  // 5. Anti-slop cliché check
  const foundSlop = AI_SLOP_PHRASES.filter((phrase) => fullLower.includes(phrase));
  if (foundSlop.length > 0) {
    errors.push(`Wykryto zakazane AI-klisze: ${foundSlop.map((s) => `"${s}"`).join(', ')}.`);
  }

  // 6. Raw keyword stuffing check
  for (const kwPattern of RAW_KEYWORD_STUFFING_PATTERNS) {
    if (kwPattern.test(fullText)) {
      errors.push(`Wykryto nienaturalne upychanie słów kluczowych (keyword stuffing): ${kwPattern.source}.`);
    }
  }

  // 7. Fake case study / fake interview detector (strict for B2B)
  if (isB2B) {
    for (const fakePattern of FAKE_PERSONA_PATTERNS) {
      if (fakePattern.test(article.title || '') || fakePattern.test(article.excerpt || '')) {
        errors.push(`Wykryto wzorzec fikcyjnego case study lub wywiadu w tytule/zajawce (${fakePattern.source}).`);
      }
    }
    if (/^(ile\s+kosztuj[ąe]\s+cię|ile\s+tracisz)/i.test(lowerTitle)) {
      errors.push('Tytuł używa zakazanego, powtarzalnego wzorca "Ile kosztują Cię / Ile tracisz".');
    }
  }

  // 8. Anti-cannibalization against existing articles in GitHub repo
  let maxTitleSimilarity = 0;
  let closestExistingTitle: string | undefined;
  for (const existing of existingArticles) {
    const titleSim = computeTokenSimilarity(article.title || '', existing.title);
    const slugSim = computeTokenSimilarity((article.slug || '').replace(/-/g, ' '), existing.slug.replace(/-/g, ' '));
    const sim = Math.max(titleSim, slugSim);
    if (sim > maxTitleSimilarity) {
      maxTitleSimilarity = sim;
      closestExistingTitle = existing.title;
    }
  }

  if (maxTitleSimilarity >= 0.68) {
    errors.push(
      `Ryzyko kanibalizacji SEO: nowy artykuł jest zbyt podobny (${Math.round(
        maxTitleSimilarity * 100
      )}%) do istniejącego wpisu "${closestExistingTitle}".`
    );
  } else if (maxTitleSimilarity >= 0.5) {
    warnings.push(
      `Umiarkowane podobieństwo (${Math.round(maxTitleSimilarity * 100)}%) do istniejącego wpisu "${closestExistingTitle}".`
    );
  }

  // 9. Verify internal links present
  const blogBase = (client.blogBasePath || '/blog').replace(/\/+$/, '');
  const validSlugs = new Set(existingArticles.map((a) => a.slug.toLowerCase()));
  const internalLinkRegex = new RegExp(`\\]\\((${blogBase.replace('/', '\\/')}\\/([a-z0-9-]+))\\/?\\)`, 'gi');
  const verifiedLinks: string[] = [];
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = internalLinkRegex.exec(content)) !== null) {
    const fullPath = linkMatch[1];
    const slug = linkMatch[2].toLowerCase();
    if (validSlugs.has(slug)) {
      verifiedLinks.push(fullPath);
    }
  }

  if (existingArticles.length >= 3 && verifiedLinks.length === 0) {
    warnings.push('Brak kontekstowych linków wewnętrznych do innych istniejących wpisów blogowych w treści.');
  }

  // 10. Check keyword relevance (at least 1 meaningful token of primaryKeyword appears in title or first 300 chars)
  const primaryWords = topic.primaryKeyword
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  const introAndTitle = `${lowerTitle} ${lowerContent.slice(0, 500)}`;
  const matchedPrimaryTokens = primaryWords.filter((w) => introAndTitle.includes(w.slice(0, Math.min(5, w.length))));
  if (primaryWords.length > 0 && matchedPrimaryTokens.length === 0) {
    warnings.push(`Główna fraza tematu ("${topic.primaryKeyword}") jest słabo widoczna w tytule i wstępie.`);
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings,
    stats: {
      wordCount,
      h2Count: h2Matches.length,
      internalLinksVerified: Array.from(new Set(verifiedLinks)),
      maxTitleSimilarity,
      closestExistingTitle,
    },
  };
}
