import OpenAI from 'openai';
import { isB2BClient } from './config';
import { discoverLongTailKeywords } from './seo/autocomplete';
import { BANNED_TITLE_PATTERNS, countWords, evaluateArticleQuality } from './seo/qualityGate';
import {
  formatIsoDate,
  formatPolishDate,
  getSeasonalContext,
  POLISH_MONTHS_NOMINATIVE,
} from './seo/seasonal';
import { buildSeoBrief } from './seo/strategist';
import { selectNextTopic } from './seo/taxonomy';
import {
  ClientConfig,
  GenerateResult,
  HistoryEntry,
  PublishedPostSummary,
  SeoBrief,
} from './types';

export type { GenerateResult };

const OPENAI_TIMEOUT_MS = 120_000;

let cachedOpenAIClient: OpenAI | null = null;

function getOpenAIClient(): OpenAI {
  if (!cachedOpenAIClient) {
    cachedOpenAIClient = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      timeout: OPENAI_TIMEOUT_MS,
      maxRetries: 2,
    });
  }
  return cachedOpenAIClient;
}

// ─────────────────────────────────────────────────────────────
// ARTICLE SANITIZER & ARTIFACT REMOVER
// ─────────────────────────────────────────────────────────────

export function sanitizeSlug(rawSlug: string, fallback: string): string {
  const cleaned = (rawSlug || fallback || 'artykul')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  const words = cleaned.split('-').filter(Boolean).slice(0, 7);
  return words.join('-') || 'artykul';
}

export function estimateReadTime(markdown: string): string {
  const words = countWords(markdown);
  const minutes = Math.max(3, Math.ceil(words / 190));
  return `${minutes} min`;
}

export function sanitizeArticle(
  article: GenerateResult,
  client: ClientConfig,
  isB2B: boolean,
  options?: {
    isoDate?: string;
    polishDate?: string;
    validRepoSlugs?: Set<string>;
    fallbackRelatedSlugs?: string[];
  }
): GenerateResult {
  let content = article.markdown_content || '';

  // 1. Strip code fences if LLM wrapped markdown_content
  content = content.replace(/^```(?:markdown|md)?\s*\r?\n?/i, '').replace(/\r?\n?```\s*$/i, '');

  // 2. Strip accidental YAML frontmatter inside markdown_content
  content = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

  // 3. Strip initial # H1 heading if present
  content = content.replace(/^#\s+[^\r\n]+\r?\n+/, '');

  // 4. Strip raw HTML tags cleanly if any leaked
  content = content.replace(/<br\s*\/?>/gi, '\n');

  // 5. Enforce BROSYSTEMS branding everywhere
  const replaceOldBrand = (val?: string) => (val ? val.replace(/Webbroskidev/gi, 'BROSYSTEMS') : val);
  content = content.replace(/Webbroskidev/gi, 'BROSYSTEMS');
  article.title = replaceOldBrand(article.title) || 'Artykuł';
  article.metaTitle = replaceOldBrand(article.metaTitle);
  article.metaDescription = replaceOldBrand(article.metaDescription);
  article.description = replaceOldBrand(article.description) || article.metaDescription || '';
  article.excerpt = replaceOldBrand(article.excerpt);
  article.ctaTitle = replaceOldBrand(article.ctaTitle);
  article.ctaDescription = replaceOldBrand(article.ctaDescription);

  // 6. Replace placeholder CTAs
  const placeholderPatterns = [
    /\*\*\[Tekst zachęty do działania[^\]]*\]\(\/oferta\)\*\*/gi,
    /\*\*\[Twoje dynamiczne[^\]]*\]\(\/oferta\)\*\*/gi,
    /\*\*\[Twoje perswazyjne[^\]]*\]\(\/oferta\)\*\*/gi,
    /\*\*\[\[?CTA\]?\]\(\/oferta\)\*\*/gi,
    /\*\*\[\[?Link\]?\]\(\/oferta\)\*\*/gi,
    /\*\*\[\[?Tw[oó]j tekst\]?\]\(\/oferta\)\*\*/gi,
    /\[Tekst zachęty do działania[^\]]*\]\(\/oferta\)/gi,
    /\[Twoje dynamiczne[^\]]*\]\(\/oferta\)/gi,
    /\[Twoje perswazyjne[^\]]*\]\(\/oferta\)/gi,
    /\[\[?CTA\]?\]\(\/oferta\)/gi,
    /\[\[?Link\]?\]\(\/oferta\)/gi,
    /\[\[?Tw[oó]j tekst\]?\]\(\/oferta\)/gi,
  ];

  const defaultCta = '**[Sprawdź, jak uruchomić stronę i rezerwacje bezpośrednie bez prowizji →](/oferta)**';

  for (const pattern of placeholderPatterns) {
    if (pattern.test(content)) {
      console.warn(`[Sanitizer] Replaced placeholder CTA matching ${pattern}`);
      content = content.replace(pattern, defaultCta);
    }
  }

  // 7. Signatures & endings
  if (isB2B) {
    const hasAuthor = /\*Autor:\s*Krzysztof Żebrowski\*/i.test(content);
    const hasOfferLink = /\[[^\]]+\]\(\/oferta\)/.test(content);

    if (!hasOfferLink) {
      content = content.trim() + `\n\n${defaultCta}`;
    }
    if (!hasAuthor) {
      content = content.trim() + '\n\n*Autor: Krzysztof Żebrowski*';
    }
  } else {
    const hasHostSignature = /\*Gospodarze?[^*]*\*/i.test(content);
    if (!hasHostSignature) {
      content = content.trim() + `\n\n*Gospodarze — ${client.clientName}*`;
    }

    const slopOpeners = [
      /^W dzisiejszym (?:zabieganym|szybkim|dynamicznym) świecie[^.\n]*[.\n]\s*/i,
      /^Każdy z nas marzy o (?:chwili|ucieczce)[^.\n]*[.\n]\s*/i,
      /^W dobie (?:pośpiechu|stresu|cyfryzacji)[^.\n]*[.\n]\s*/i,
    ];
    for (const opener of slopOpeners) {
      if (opener.test(content)) {
        console.warn(`[Sanitizer] Removed generic AI opener matching ${opener}`);
        content = content.replace(opener, '').trim();
      }
    }
  }

  // 8. Whitelist relatedSlugs strictly against real repo slugs (zero hallucinated slugs!)
  const validSlugs = options?.validRepoSlugs;
  if (Array.isArray(article.relatedSlugs)) {
    article.relatedSlugs = Array.from(
      new Set(
        article.relatedSlugs.filter(slug => {
          if (!slug || !/^[a-z0-9-]+$/.test(slug)) return false;
          if (slug.includes('slug-istniejacego') || slug.includes('slug-1') || slug.includes('twoj-slug')) {
            return false;
          }
          if (validSlugs && validSlugs.size > 0) {
            return validSlugs.has(slug);
          }
          return true;
        })
      )
    );
  }
  if ((!article.relatedSlugs || article.relatedSlugs.length === 0) && options?.fallbackRelatedSlugs?.length) {
    article.relatedSlugs = options.fallbackRelatedSlugs.slice(0, 3);
  }

  // 9. Guarantee required dates, descriptions, slug, and readTime
  const now = new Date();
  article.date = options?.isoDate || article.date || formatIsoDate(now);
  article.updatedAt = options?.polishDate || article.updatedAt || formatPolishDate(now);
  article.description = article.description || article.metaDescription || article.excerpt || article.title;
  if (isB2B) {
    article.metaDescription = article.metaDescription || article.description;
    article.excerpt = article.excerpt || article.description;
  }
  article.slug = sanitizeSlug(article.slug, article.title);

  // 10. Format GFM tables: ensure empty line before and after tables
  content = content.replace(/([^\n])\r?\n(\|.+?\|[\r\t ]*\r?\n\|[-: |]+?\|)/g, '$1\n\n$2');
  content = content.replace(/(\|.+?\|)\r?\n([^\r\n|])/g, '$1\n\n$2');

  article.markdown_content = content.trim();
  article.readTime = estimateReadTime(article.markdown_content);

  return article;
}

// ─────────────────────────────────────────────────────────────
// STAGE 2 WRITER PROMPTS (B2B & B2C)
// ─────────────────────────────────────────────────────────────

function buildWriterPrompts(params: {
  client: ClientConfig;
  isB2B: boolean;
  brief: SeoBrief;
  openingHookInstruction: string;
  formatInstruction: string;
  formatTitleGuidance: string;
  isoDate: string;
  polishDate: string;
  day: number;
  monthName: string;
  year: number;
  seasonalSummary: string;
  recentTitles: string[];
}): { systemPrompt: string; userPrompt: string } {
  const {
    client,
    isB2B,
    brief,
    openingHookInstruction,
    formatInstruction,
    formatTitleGuidance,
    isoDate,
    polishDate,
    day,
    monthName,
    year,
    seasonalSummary,
    recentTitles,
  } = params;

  const internalLinksBlock =
    brief.internalLinks.length > 0
      ? brief.internalLinks
          .map(l => `- [${l.anchorSuggestion}](${l.urlPath}) (slug: "${l.slug}")`)
          .join('\n')
      : 'Brak — nie wstawiaj wymyślonych linków wewnętrznych.';

  if (isB2B) {
    const systemPrompt = `Jesteś doświadczonym praktykiem branży hospitality i strategiem SEO piszącym dla agencji technologicznej BROSYSTEMS (brosystems.pl), prowadzonej przez Krzysztofa Żebrowskiego.
Rynek docelowy: ${client.location}.

## BRANDING I ZASADY UCZCIWOŚCI (ZERO FAKE STORYTELLING):
- Nazwa marki: wyłącznie "BROSYSTEMS" (nigdy "Webbroskidev").
- Autor: Krzysztof Żebrowski.
- CAŁKOWITY ZAKAZ zmyślonych case studies i fikcyjnych imion klientów (NIGDY nie pisz „Jak Katarzyna z Zakopanego…”, „Marek z Białki…”, „Anna z Kościeliska…”).
- CAŁKOWITY ZAKAZ fikcyjnych wywiadów („Rozmowa z…”, „Wywiad: …”).
- Zamiast wymyślonych historii pokazuj **uczciwe, jawnie oznaczone modelowe kalkulacje** (np. „Modelowa kalkulacja dla 3 domków / pensjonatu 10 pokoi / obiektu 20 pokoi”), realne procedury, konkretne mechanizmy rynkowe i twardą matematykę w PLN.
- Pisz prostym, rzeczowym językiem biznesowym właściciela obiektu. Jeśli używasz terminu branżowego, którego ludzie faktycznie szukają w Google (np. Channel Manager, iCal, RODO, SEO), wyjaśnij go od razu w praktyczny sposób bez korporacyjnego żargonu.

## ANTY-SLOP I ZAKAZY:
- ZERO szablonowych otwarć o pogodzie i martwym sezonie (CAŁKOWITY ZAKAZ zdań typu „Listopad/Grudzień na Podhalu to czas…”, „Telefony milkną/milczą…”, „Martwy sezon to szansa…”).
- ZERO wypełniaczy AI: „W dzisiejszych czasach…”, „Nie jest tajemnicą…”, „Kluczem do sukcesu jest…”, „W dobie cyfryzacji…”, „Warto wspomnieć, że…”, „Podsumowując…”.
- Zakazane wzorce tytułu: ${BANNED_TITLE_PATTERNS.map(p => `"${p}"`).join(', ')}.
- Każdy kluczowy wniosek popieraj liczbą (kwotą w PLN, procentem, czasem w godzinach lub konkretnym kryterium technicznym).

## WYMAGANIA SEO I STRUKTURY MARKDOWN:
1. Długość: **1200–1600 słów** konkretnej treści (minimum 1100 słów).
2. ZAKAZ nagłówka H1 (\`#\`) w \`markdown_content\` — zacznij bezpośrednio od pierwszego akapitu zgodnego z wybranym otwarciem (Opening Hook).
3. Nagłówki: 5–7 sekcji \`## \` (H2) opartych na zatwierdzonym planie z briefu. Pierwsze zdanie pod każdym H2 powinno dawać konkretną odpowiedź/tezę (pod Google Featured Snippets i AI Overviews).
4. Tabela GFM: minimum 1 czytelna tabela Markdown (pusta linia przed i po tabeli, bez znaków nowej linii w komórkach).
5. Linkowanie wewnętrzne: jeśli poniżej podano istniejące artykuły z bloga, wpleć naturalnie w treść 1–2 linki Markdown do nich (dokładnie używając podanych ścieżek \`/blog/...\`) i wpisz wybrane slugi do \`relatedSlugs\`. NIGDY nie wymyślaj nieistniejących URL-i ani slugów.
6. Zero surowego HTML (\`<br>\`, \`<div>\`, \`<a>\`, itp.).
7. Zakończenie \`markdown_content\`: po ostatnim akapicie dodaj pustą linię, następnie unikalny pogrubiony link CTA do \`/oferta\` ze strzałką \`→\` (np. \`**[Sprawdź, jak uruchomić rezerwacje bezpośrednie bez prowizji →](/oferta)**\`), pustą linię i podpis \`*Autor: Krzysztof Żebrowski*\`. Zero placeholderów.

## FORMAT ODPOWIEDZI — WYŁĄCZNIE JSON:
{
  "title": "Unikalny tytuł SEO 45–68 znaków",
  "metaTitle": "Tytuł SEO max 60 znaków zakończony '| BROSYSTEMS'",
  "metaDescription": "Meta opis 125–155 znaków — konkretna korzyść i zachęta do kliknięcia",
  "description": "Identyczny jak metaDescription",
  "date": "${isoDate}",
  "updatedAt": "${polishDate}",
  "slug": "krotki-slug-seo-bez-polskich-znakow-max-6-slow",
  "category": "${brief.category}",
  "excerpt": "Rzeczowy 2-zdaniowy skrót artykułu (130–190 znaków)",
  "relatedSlugs": ["tylko istniejące slugi z listy poniżej"],
  "ctaTitle": "Krótki, konkretny nagłówek sekcji CTA dopasowany do tematu",
  "ctaDescription": "1–2 rzeczowe zdania jak BROSYSTEMS pomaga wdrożyć opisane rozwiązanie",
  "ctaLabel": "Poznaj ofertę",
  "ctaHref": "/oferta",
  "markdown_content": "Pełna treść artykułu w czystym Markdown (1200–1600 słów, bez H1, bez HTML)"
}`;

    const userPrompt = `Napisz artykuł B2B ściśle według poniższego briefu SEO. Data publikacji: ${day} ${monthName} ${year}.

BRIEF SEO:
- Proponowany tytuł (możesz go lekko ulepszyć, zachowując unikalność): "${brief.workingTitle}"
- Główna fraza kluczowa (umieść naturalnie w tytule, wstępie i co najmniej jednym H2): "${brief.primaryKeyword}"
- Frazy wspierające: ${brief.secondaryKeywords.join(', ')}
- Pytania użytkowników z Google do pokrycia w treści:
${brief.longTailQuestions.map(q => `  - ${q}`).join('\n') || '  - (brak dodatkowych pytań)'}
- Odbiorca: ${brief.targetAudience}
- Unikalny kąt artykułu: ${brief.uniqueAngle}
- Format: ${brief.formatName}
  Instrukcja formatu: ${formatInstruction}
  Wskazówka do tytułu: ${formatTitleGuidance}
- STYL OTWARCIA (OBOWIĄZKOWY dla 1. akapitu): ${openingHookInstruction}
- Plan nagłówków H2:
${brief.h2Outline.length > 0 ? brief.h2Outline.map((h, i) => `  ${i + 1}. ${h}`).join('\n') : '  (zaproponuj 5–6 konkretnych H2 pasujących do formatu)'}
- Konkretne dane/elementy do uwzględnienia:
${brief.concreteDetailsToInclude.length > 0 ? brief.concreteDetailsToInclude.map(d => `  - ${d}`).join('\n') : '  - Minimum 4 realne kalkulacje w PLN (jawnie oznaczone jako modelowe dla małego/średniego/dużego obiektu)'}

KONTEKST KALENDARZOWY (wpleć naturalnie tam, gdzie ma sens biznesowy — nie jako pusty wstęp):
${seasonalSummary}

ISTNIEJĄCE ARTYKUŁY DO LINKOWANIA WEWNĘTRZNEGO (użyj 1–2 w treści oraz w relatedSlugs):
${internalLinksBlock}

ISTNIEJĄCE TYTUŁY NA BLOGU (NIE powtarzaj ich konstrukcji ani tez):
${recentTitles.slice(0, 25).map(t => `- "${t}"`).join('\n') || '(brak)'}`;

    return { systemPrompt, userPrompt };
  }

  // ── B2C WRITER PROMPT ──
  const systemPrompt = `Jesteś gospodarzem obiektu noclegowego "${client.clientName}" (${client.clientType}) w lokalizacji: ${client.location}.
Atrakcje i okolica, które znasz z codziennego życia: ${client.attractionsList.join('; ')}.

Piszesz praktyczny, autentyczny poradnik SEO na bloga swojego obiektu — jak konkretny, życzliwy gospodarz rozmawiający z gośćmi przed wyjściem na szlak lub planowaniem przyjazdu.

## ABSOLUTNA OCHRONA PRZED AI SLOPEM:
CAŁKOWITY ZAKAZ używania fraz marketingowych:
- „W dzisiejszym zabieganym świecie…”, „W dobie pośpiechu…”, „Każdy z nas marzy o ucieczce…”
- „Oaza spokoju / ciszy / relaksu”, „z dala od zgiełku miasta”, „magiczne miejsce / zakątek / atmosfera”, „miejsce z duszą”
- „Raj dla miłośników…”, „niezapomniane wrażenia / chwile”, „zapierające dech w piersiach widoki”, „perła regionu”, „skradnie Twoje serce”
- „Idealne miejsce na wypoczynek”, „doskonała baza wypadowa”, „zanurz się w naturze”, „harmonijne połączenie tradycji i nowoczesności”
- „Nie od dziś wiadomo…”, „Warto wspomnieć, że…”, „Należy podkreślić…”, „Podsumowując, jeśli szukasz idealnego miejsca…”

## TWARDE LOKALNE DETALE:
- Zamiast ogólników podawaj realne czasy dojścia/dojazdu, nazwy kolorów szlaków lub punktów orientacyjnych, godziny najlepszego wyjścia (żeby uniknąć tłumów i korków), praktyczne wskazówki parkingowe i ubiór pod obecną pogodę.
- Nie zmyślaj nieistniejących adresów ani dokładnych cen biletów co do grosza, jeśli mogą się zmieniać — podawaj uczciwe orientacyjne widełki lub wskazówkę, gdzie sprawdzić aktualny cennik/rozkład.
- Bądź wierny specyfice obiektu "${client.clientName}" (${client.clientType}) — wspomnij naturalnie, jak lokalizacja i udogodnienia obiektu ułatwiają opisywany plan.

## STRUKTURA SEO I MARKDOWN:
1. Długość: **950–1300 słów** konkretnej treści (minimum 850 słów).
2. ZAKAZ nagłówka H1 (\`#\`) w \`markdown_content\` — zacznij bezpośrednio od pierwszego akapitu zgodnego z wybranym otwarciem (Opening Hook).
3. Nagłówki: 4–6 sekcji \`## \` (H2) odpowiadających dokładnie na pytania turystów z briefu.
4. Jeśli porównujesz trasy, czasy lub opcje — dodaj czytelną tabelę GFM (pusta linia przed i po tabeli).
5. Linkowanie wewnętrzne: jeśli poniżej podano istniejące artykuły na blogu obiektu, wpleć naturalnie 1–2 linki Markdown (\`/blog/...\`).
6. Zero surowego HTML.
7. Zakończenie: naturalne, nienachalne zaproszenie do bezpośredniej rezerwacji pobytu w "${client.clientName}" (bez prowizji pośredników i z bezpośrednim kontaktem z gospodarzami), pusta linia i podpis \`*Gospodarze — ${client.clientName}*\`.

## FORMAT ODPOWIEDZI — WYŁĄCZNIE JSON:
{
  "title": "Konkretny, autentyczny tytuł SEO 45–68 znaków",
  "description": "Rzeczowy opis meta 125–155 znaków bez marketingowego bełkotu",
  "metaDescription": "Identyczny jak description",
  "date": "${isoDate}",
  "updatedAt": "${polishDate}",
  "slug": "krotki-slug-seo-bez-polskich-znakow-max-6-slow",
  "category": "${brief.category}",
  "excerpt": "Ciepłe, rzeczowe 2-zdaniowe podsumowanie (120–180 znaków)",
  "relatedSlugs": ["tylko istniejące slugi z listy poniżej"],
  "markdown_content": "Pełna treść artykułu w czystym Markdown (950–1300 słów, bez H1, bez HTML)"
}`;

  const userPrompt = `Napisz artykuł B2C na bloga obiektu "${client.clientName}" ściśle według poniższego briefu SEO. Data: ${day} ${monthName} ${year}.

BRIEF SEO:
- Proponowany tytuł: "${brief.workingTitle}"
- Główna fraza kluczowa (umieść naturalnie w tytule, wstępie i min. jednym H2): "${brief.primaryKeyword}"
- Frazy wspierające: ${brief.secondaryKeywords.join(', ')}
- Pytania turystów z Google do pokrycia:
${brief.longTailQuestions.map(q => `  - ${q}`).join('\n') || '  - (brak dodatkowych pytań)'}
- Dla kogo piszemy: ${brief.targetAudience}
- Unikalny kąt artykułu: ${brief.uniqueAngle}
- Format: ${brief.formatName}
  Instrukcja formatu: ${formatInstruction}
  Wskazówka do tytułu: ${formatTitleGuidance}
- STYL OTWARCIA (OBOWIĄZKOWY dla 1. akapitu): ${openingHookInstruction}
- Plan nagłówków H2:
${brief.h2Outline.length > 0 ? brief.h2Outline.map((h, i) => `  ${i + 1}. ${h}`).join('\n') : '  (zaproponuj 5 konkretnych H2)'}
- Konkretne lokalne detale do zawarcia:
${brief.concreteDetailsToInclude.length > 0 ? brief.concreteDetailsToInclude.map(d => `  - ${d}`).join('\n') : '  - Konkretne odległości, czasy, godziny wyjścia i praktyczne wskazówki dla gości'}

KONTEKST SEZONOWY (uwzględnij realne warunki o tej porze roku):
${seasonalSummary}

ISTNIEJĄCE ARTYKUŁY DO LINKOWANIA WEWNĘTRZNEGO (użyj 1–2 jeśli pasują):
${internalLinksBlock}

ISTNIEJĄCE TYTUŁY NA BLOGU (NIE powtarzaj ich tematu ani tytułu!):
${recentTitles.slice(0, 25).map(t => `- "${t}"`).join('\n') || '(brak)'}`;

  return { systemPrompt, userPrompt };
}

// ─────────────────────────────────────────────────────────────
// MAIN TWO-STAGE SEO GENERATION + QUALITY GATE PIPELINE
// ─────────────────────────────────────────────────────────────

export async function generateContent(
  client: ClientConfig,
  historyEntries: HistoryEntry[],
  existingPosts: PublishedPostSummary[] = [],
  options?: { now?: Date; skipAutocomplete?: boolean }
): Promise<GenerateResult> {
  const now = options?.now || new Date();
  const isoDate = formatIsoDate(now);
  const polishDate = formatPolishDate(now);
  const day = now.getDate();
  const monthName = POLISH_MONTHS_NOMINATIVE[now.getMonth()];
  const year = now.getFullYear();

  const isB2B = isB2BClient(client);
  const seasonal = getSeasonalContext(now);
  const openai = getOpenAIClient();

  // 1. Select Pillar, Cluster, Format, Opening Hook & Focus Keyword with anti-repetition
  const selection = selectNextTopic(client, isB2B, historyEntries, existingPosts, now);
  console.log(
    `[SEO Engine] [${client.clientId}] Selected cluster="${selection.cluster.id}" pillar="${selection.cluster.pillarId}" format="${selection.format.id}" hook="${selection.openingHook.id}" kw="${selection.focusKeyword}" (${selection.selectionReason})`
  );

  // 2. Discover real Polish long-tail queries via free Google Autocomplete (graceful fallback)
  let autocompleteSuggestions: string[] = [];
  if (!options?.skipAutocomplete) {
    autocompleteSuggestions = await discoverLongTailKeywords(
      selection.focusKeyword,
      client.location,
      isB2B
    );
    console.log(
      `[SEO Engine] [${client.clientId}] Google Autocomplete returned ${autocompleteSuggestions.length} long-tail suggestions.`
    );
  }

  const pastTitles = historyEntries.map(h => h.title);

  // 3. Stage 1 — SEO Strategist Brief
  const brief = await buildSeoBrief({
    openai,
    client,
    isB2B,
    selection,
    seasonal,
    autocompleteSuggestions,
    existingPosts,
    pastTitles,
    date: now,
  });

  console.log(
    `[SEO Strategist] [${client.clientId}] Brief ready: title="${brief.workingTitle}" primaryKw="${brief.primaryKeyword}" h2s=${brief.h2Outline.length} internalLinks=${brief.internalLinks.length}`
  );

  // 4. Stage 2 — Article Writer (gpt-4.1)
  const seasonalSummary = [
    `Pora roku: ${seasonal.season}`,
    `Ruch turystyczny: ${seasonal.tourismPhase}`,
    `Pogoda: ${seasonal.weatherContext}`,
    `Horyzont planowania gości: ${seasonal.planningHorizon}`,
    `Nadchodzące wydarzenia: ${seasonal.upcomingEvents.join(', ')}`,
  ].join('\n');

  const recentTitles = Array.from(
    new Set([...pastTitles.slice().reverse(), ...existingPosts.map(p => p.title)])
  );

  const { systemPrompt, userPrompt } = buildWriterPrompts({
    client,
    isB2B,
    brief,
    openingHookInstruction: selection.openingHook.instruction,
    formatInstruction: selection.format.instruction,
    formatTitleGuidance: selection.format.titleGuidance,
    isoDate,
    polishDate,
    day,
    monthName,
    year,
    seasonalSummary,
    recentTitles,
  });

  const validRepoSlugs = new Set(existingPosts.map(p => p.slug).filter(Boolean));
  const fallbackRelatedSlugs = brief.internalLinks.map(l => l.slug);

  const completion = await openai.chat.completions.create({
    model: 'gpt-4.1',
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    response_format: { type: 'json_object' },
    temperature: 0.78,
    max_tokens: 12000,
  });

  const rawContent = completion.choices[0]?.message?.content;
  if (!rawContent) {
    throw new Error('OpenAI returned empty response during Stage 2 writing');
  }

  let result = sanitizeArticle(JSON.parse(rawContent) as GenerateResult, client, isB2B, {
    isoDate,
    polishDate,
    validRepoSlugs,
    fallbackRelatedSlugs,
  });

  // 5. Stage 3 — Deterministic Anti-Slop & Originality Quality Gate
  let quality = evaluateArticleQuality(result, brief, existingPosts, pastTitles, isB2B);
  console.log(
    `[Quality Gate] [${client.clientId}] Initial score=${quality.score}/100 passed=${quality.passed} words=${quality.wordCount} h2=${quality.h2Count} maxSim=${Math.round(quality.maxTitleSimilarity * 100)}%`
  );

  if (!quality.passed) {
    const defects = [
      ...quality.hardFailures.map(f => `[BŁĄD KRYTYCZNY] ${f}`),
      ...quality.warnings.map(w => `[OSTRZEŻENIE] ${w}`),
    ];
    console.warn(
      `[Quality Gate] [${client.clientId}] Article failed quality gate — running targeted revision:\n  - ${defects.join('\n  - ')}`
    );

    const revisionCompletion = await openai.chat.completions.create({
      model: 'gpt-4.1',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
        { role: 'assistant', content: rawContent },
        {
          role: 'user',
          content: `Twój szkic NIE przeszedł automatycznej kontroli jakości SEO (ocena ${quality.score}/100). Popraw WYŁĄCZNIE poniższe problemy i zwróć kompletny, poprawiony obiekt JSON:

${defects.map((d, i) => `${i + 1}. ${d}`).join('\n')}

Zachowaj spójność merytoryczną, usuń wszystkie wskazane frazy slopu/błędy i upewnij się, że artykuł ma odpowiednią długość oraz unikalny tytuł.`,
        },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.7,
      max_tokens: 12000,
    });

    const revisedRaw = revisionCompletion.choices[0]?.message?.content;
    if (revisedRaw) {
      const revised = sanitizeArticle(JSON.parse(revisedRaw) as GenerateResult, client, isB2B, {
        isoDate,
        polishDate,
        validRepoSlugs,
        fallbackRelatedSlugs,
      });
      const revisedQuality = evaluateArticleQuality(revised, brief, existingPosts, pastTitles, isB2B);
      console.log(
        `[Quality Gate] [${client.clientId}] Revised score=${revisedQuality.score}/100 passed=${revisedQuality.passed} words=${revisedQuality.wordCount} maxSim=${Math.round(revisedQuality.maxTitleSimilarity * 100)}%`
      );
      if (revisedQuality.score >= quality.score) {
        result = revised;
        quality = revisedQuality;
      }
    }
  }

  result.seoMeta = {
    pillarId: brief.pillarId,
    clusterId: brief.clusterId,
    primaryKeyword: brief.primaryKeyword,
    searchIntent: brief.searchIntent,
    formatId: brief.formatId,
    openingHookId: brief.openingHookId,
    qualityScore: quality.score,
    autocompleteUsed: autocompleteSuggestions.length > 0,
    internalLinksCount: result.relatedSlugs?.length || 0,
  };

  console.log(
    `[SEO Engine] [${client.clientId}] Final article ready: "${result.title}" (${result.slug}) — ${quality.wordCount} words, quality=${quality.score}/100`
  );

  return result;
}
