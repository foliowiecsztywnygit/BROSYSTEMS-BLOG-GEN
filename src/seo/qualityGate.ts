import { GenerateResult, PublishedPostSummary, QualityReport, SeoBrief } from '../types';
import { computeStemSimilarity, normalizePolish } from './taxonomy';

export const BANNED_TITLE_PATTERNS = [
  'ile kosztują cię',
  'ile tracisz',
  'ile kosztuje cię',
  'ile pieniędzy tracisz',
  'ile kosztuje cię brak',
  'ile cię kosztuje',
  'jak zoptymalizować',
  'dlaczego strona responsywna',
  'wywiad:',
  'rozmowa z ',
  'opowiada:',
];

// Hard-banned AI slop phrases across both B2B & B2C
const SLOP_PHRASES_COMMON = [
  'w dzisiejszym zabieganym świecie',
  'w dzisiejszych czasach',
  'w dobie cyfryzacji',
  'w dobie pośpiechu',
  'nie jest tajemnicą',
  'nie od dziś wiadomo',
  'kluczem do sukcesu jest',
  'podsumowując, jeśli szukasz idealnego',
  'warto wspomnieć, że',
  'należy podkreślić, że',
  'bez wątpienia warto',
  'webbroskidev',
  'tekst zachęty do działania',
  'twoje dynamiczne, kontekstowe',
];

const SLOP_PHRASES_B2B = [
  'telefony milkną',
  'telefony milczą',
  'telefon milczy',
  'martwy sezon to szansa',
  'martwy sezon to czas',
  'listopad na podhalu to czas',
  'listopad w górach to cichy czas',
  'listopad w podhalu',
];

const SLOP_PHRASES_B2C = [
  'oaza spokoju',
  'oaza ciszy',
  'oaza relaksu',
  'z dala od zgiełku',
  'z dala od codzienności',
  'magiczne miejsce',
  'magiczny zakątek',
  'magiczna atmosfera',
  'miejsce z duszą',
  'raj dla miłośników',
  'raj dla narciarzy',
  'raj dla piechurów',
  'niezapomniane wrażenia',
  'niezapomniane chwile',
  'zapierające dech w piersiach',
  'perła regionu',
  'perła tatr',
  'klejnot w koronie',
  'skradnie twoje serce',
  'idealne miejsce na wypoczynek',
  'doskonała baza wypadowa',
  'zanurz się w naturze',
  'zanurz się w ciszy',
  'harmonijne połączenie tradycji',
  'każdy z nas marzy o ucieczce',
];

// Detects fabricated Polish case-study personas in B2B titles/text
const FAKE_PERSONA_TITLE_REGEX = /^(?:jak|historia)\s+[A-ZĄĆĘŁŃÓŚŹŻ][a-ząćęłńóśźż]+\s+z\s+[A-ZĄĆĘŁŃÓŚŹŻ]/i;
const RAW_HTML_TAG_REGEX = /<(?:div|span|p|br|a|button|h[1-6]|ul|ol|li|table|tr|td|section|article|img)\b[^>]*>/i;

export function countWords(markdown: string): number {
  return markdown
    .replace(/[#>*_`|[\]()]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 0).length;
}

export function countH2Headings(markdown: string): number {
  const matches = markdown.match(/^##\s+.+$/gm);
  return matches ? matches.length : 0;
}

export function evaluateArticleQuality(
  article: GenerateResult,
  brief: SeoBrief,
  existingPosts: PublishedPostSummary[],
  pastTitles: string[],
  isB2B: boolean
): QualityReport {
  const hardFailures: string[] = [];
  const warnings: string[] = [];
  let score = 100;

  const content = article.markdown_content || '';
  const contentLower = content.toLowerCase();
  const title = (article.title || '').trim();
  const titleLower = title.toLowerCase();

  const wordCount = countWords(content);
  const h2Count = countH2Headings(content);
  const minWords = isB2B ? 1050 : 800;

  // 1. Word count
  if (wordCount < minWords) {
    hardFailures.push(`Artykuł jest za krótki: ${wordCount} słów (minimum ${minWords}). Rozwiń sekcje o konkretne detale, koszty i kroki.`);
    score -= 30;
  } else if (wordCount < brief.targetWordCount - 150) {
    warnings.push(`Długość ${wordCount} słów jest poniżej celu (${brief.targetWordCount}).`);
    score -= 8;
  }

  // 2. Structure checks
  if (/^#\s+/m.test(content)) {
    hardFailures.push('Treść markdown_content zawiera nagłówek H1 (#). Usuń go — H1 jest generowane automatycznie z pola title.');
    score -= 15;
  }

  if (h2Count < 4) {
    hardFailures.push(`Za mało sekcji H2 (##): znaleziono ${h2Count}, wymagane minimum 4.`);
    score -= 20;
  }

  if (RAW_HTML_TAG_REGEX.test(content)) {
    hardFailures.push('W treści wykryto surowy HTML. Używaj wyłącznie czystego Markdown.');
    score -= 20;
  }

  // 3. Banned title patterns & fake personas (B2B)
  for (const banned of BANNED_TITLE_PATTERNS) {
    if (titleLower.includes(banned)) {
      hardFailures.push(`Tytuł "${title}" łamie zakazany wzorzec "${banned}".`);
      score -= 25;
    }
  }

  if (isB2B && FAKE_PERSONA_TITLE_REGEX.test(title)) {
    hardFailures.push(`Tytuł "${title}" wygląda na zmyślone case study z fikcyjną osobą — zakazane.`);
    score -= 30;
  }

  // 4. AI Slop detection
  const slopList = [
    ...SLOP_PHRASES_COMMON,
    ...(isB2B ? SLOP_PHRASES_B2B : SLOP_PHRASES_B2C),
  ];

  const foundSlop: string[] = [];
  for (const phrase of slopList) {
    if (contentLower.includes(phrase) || titleLower.includes(phrase)) {
      foundSlop.push(phrase);
    }
  }

  if (foundSlop.length > 0) {
    hardFailures.push(`Wykryto zakazane frazy AI slopu: ${foundSlop.map(p => `"${p}"`).join(', ')}. Usuń je i zastąp konkretem.`);
    score -= Math.min(35, foundSlop.length * 15);
  }

  // 5. Originality / anti-duplication against existing repo titles + history
  const comparisonTitles = Array.from(
    new Set([
      ...existingPosts.map(p => p.title).filter(Boolean),
      ...pastTitles.filter(Boolean),
    ])
  );

  let maxTitleSimilarity = 0;
  let mostSimilarTitle: string | undefined;

  for (const existingTitle of comparisonTitles) {
    const sim = computeStemSimilarity(title, existingTitle);
    if (sim > maxTitleSimilarity) {
      maxTitleSimilarity = sim;
      mostSimilarTitle = existingTitle;
    }
  }

  if (maxTitleSimilarity >= 0.55) {
    hardFailures.push(
      `Tytuł "${title}" jest zbyt podobny (${Math.round(maxTitleSimilarity * 100)}%) do istniejącego artykułu "${mostSimilarTitle}". Zmień kąt i tytuł na wyraźnie inny.`
    );
    score -= 35;
  } else if (maxTitleSimilarity >= 0.4) {
    warnings.push(
      `Umiarkowane podobieństwo tytułu (${Math.round(maxTitleSimilarity * 100)}%) do "${mostSimilarTitle}".`
    );
    score -= 10;
  }

  // 6. SEO Primary Keyword presence (normalized stems in title or first 1200 chars)
  const normPrimary = normalizePolish(brief.primaryKeyword);
  const normTitle = normalizePolish(title);
  const normIntro = normalizePolish(content.slice(0, 1400));
  const primaryWords = normPrimary.split(/\s+/).filter(w => w.length >= 4);

  if (primaryWords.length > 0) {
    const matchedInTitleOrIntro = primaryWords.filter(
      w => normTitle.includes(w.slice(0, 5)) || normIntro.includes(w.slice(0, 5))
    ).length;
    if (matchedInTitleOrIntro / primaryWords.length < 0.5) {
      warnings.push(`Fraza główna "${brief.primaryKeyword}" słabo widoczna w tytule i wstępie.`);
      score -= 10;
    }
  }

  // 7. Concrete value check: B2B requires PLN calculations + Markdown table
  if (isB2B) {
    const plnMatches = content.match(/\b\d[\d\s.,]*\s*(?:zł|PLN)\b/gi) || [];
    if (plnMatches.length < 3) {
      hardFailures.push(`Za mało konkretnych kwot w PLN (${plnMatches.length}). Wymagane minimum 3 realne kalkulacje finansowe.`);
      score -= 20;
    }

    const hasTable = /\|.+\|\r?\n\|[\s:-]+\|/m.test(content);
    if (!hasTable) {
      warnings.push('Brak tabeli Markdown (GFM) w artykule B2B.');
      score -= 10;
    }

    if (!/\[[^\]]+\]\(\/oferta\)/.test(content)) {
      warnings.push('Brak linku CTA do /oferta.');
      score -= 5;
    }
  }

  // 8. Meta fields hygiene
  const desc = (article.metaDescription || article.description || '').trim();
  if (desc.length < 80 || desc.length > 175) {
    warnings.push(`Meta description ma ${desc.length} znaków (optymalnie 120–155).`);
    score -= 5;
  }

  if (title.length > 85) {
    warnings.push(`Tytuł ma ${title.length} znaków (optymalnie 45–70).`);
    score -= 5;
  }

  // 9. Verify relatedSlugs only point to REAL slugs in repo
  if (article.relatedSlugs && article.relatedSlugs.length > 0 && existingPosts.length > 0) {
    const realSlugs = new Set(existingPosts.map(p => p.slug));
    const invalidSlugs = article.relatedSlugs.filter(s => !realSlugs.has(s));
    if (invalidSlugs.length > 0) {
      warnings.push(`Usunięto nieistniejące relatedSlugs: ${invalidSlugs.join(', ')}`);
      article.relatedSlugs = article.relatedSlugs.filter(s => realSlugs.has(s));
    }
  }

  const finalScore = Math.max(0, Math.min(100, score));
  const passed = hardFailures.length === 0 && finalScore >= 75;

  return {
    score: finalScore,
    passed,
    hardFailures,
    warnings,
    wordCount,
    h2Count,
    maxTitleSimilarity,
    mostSimilarTitle,
  };
}
