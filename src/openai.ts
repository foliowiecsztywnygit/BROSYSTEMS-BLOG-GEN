import OpenAI from 'openai';
import { ClientConfig, isB2BClient } from './config';
import { ExistingArticle, GeneratedArticle } from './github';
import {
  B2B_VALID_CATEGORIES,
  B2C_VALID_CATEGORIES,
  QualityReport,
  sanitizeArticle,
  validateArticle,
} from './quality';
import { computeTokenSimilarity, TopicBrief } from './topics';
import {
  discoverLongTailQueries,
  formatAutocompleteBlock,
  OpeningHookSpec,
  selectOpeningHook,
} from './autocomplete';

const OPENAI_TIMEOUT_MS = Number(process.env.OPENAI_TIMEOUT_MS || '120000');
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4.1';

let openaiClient: OpenAI | null = null;

function getOpenAIClient(): OpenAI {
  if (!openaiClient) {
    openaiClient = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      timeout: OPENAI_TIMEOUT_MS,
      maxRetries: 2,
    });
  }
  return openaiClient;
}

export class QualityGateError extends Error {
  public readonly report: QualityReport;
  public readonly topic: TopicBrief;

  constructor(message: string, report: QualityReport, topic: TopicBrief) {
    super(message);
    this.name = 'QualityGateError';
    this.report = report;
    this.topic = topic;
  }
}

export interface GenerationOutcome {
  article: GeneratedArticle;
  quality: QualityReport;
  sources: string[];
  topic: TopicBrief;
}

const POLISH_MONTHS_GENITIVE: Record<number, string> = {
  0: 'stycznia', 1: 'lutego', 2: 'marca', 3: 'kwietnia',
  4: 'maja', 5: 'czerwca', 6: 'lipca', 7: 'sierpnia',
  8: 'września', 9: 'października', 10: 'listopada', 11: 'grudnia',
};

const POLISH_MONTHS_NOMINATIVE: Record<number, string> = {
  0: 'styczeń', 1: 'luty', 2: 'marzec', 3: 'kwiecień',
  4: 'maj', 5: 'czerwiec', 6: 'lipiec', 7: 'sierpień',
  8: 'wrzesień', 9: 'październik', 10: 'listopad', 11: 'grudzień',
};

interface SeasonalContext {
  season: string;
  tourismPhase: string;
  weatherContext: string;
  guestBehavior: string;
}

function getSeasonalContext(date: Date): SeasonalContext {
  const month = date.getMonth();
  switch (month) {
    case 0:
      return {
        season: 'zima — ferie zimowe',
        tourismPhase: 'Wysoki sezon narciarski i rotacja turnusów feryjnych',
        weatherContext: 'Zimowe warunki w górach, krótkie dni, pokrywa śnieżna na stokach',
        guestBehavior: 'Rodziny na feriach, narciarze, pobyty 4–7 dniowe i last-minute',
      };
    case 1:
      return {
        season: 'zima — końcówka ferii i Walentynki',
        tourismPhase: 'Ostatnie tury ferii zimowych oraz weekendy dla par',
        weatherContext: 'Śnieg w górach, coraz dłuższe dni, możliwe odwilże w dolinach',
        guestBehavior: 'Pary na Walentynki, rodziny z ostatnich województw feryjnych, planowanie wiosny',
      };
    case 2:
      return {
        season: 'przedwiośnie — okres przejściowy',
        tourismPhase: 'Niższy ruch między zimą a Wielkanocą, czas na rezerwacje majówki',
        weatherContext: 'Zmienna pogoda, błoto w dolinach, śnieg wciąż wysoko w górach',
        guestBehavior: 'Pobyty weekendowe, osoby szukające ciszy, planowanie Wielkanocy i majówki',
      };
    case 3:
      return {
        season: 'wiosna — przygotowanie do majówki',
        tourismPhase: 'Wielkanoc, pierwsze ciepłe weekendy, szczyt rezerwacji na majówkę',
        weatherContext: '10–18°C w dolinach, kwitnące łąki, wciąż zimowo w wyższych partiach gór',
        guestBehavior: 'Planowanie majówki i Bożego Ciała, pierwsze wycieczki piesze i rowerowe',
      };
    case 4:
      return {
        season: 'wiosna — majówka i rozruch przed latem',
        tourismPhase: 'Długie weekendy majowe i intensywne rezerwacje na lipiec–sierpień',
        weatherContext: '15–24°C, długie dni, zielone doliny',
        guestBehavior: 'Rodziny i pary na długie weekendy, rezerwowanie wakacji letnich',
      };
    case 5:
      return {
        season: 'początek lata',
        tourismPhase: 'Boże Ciało, start wakacji szkolnych w drugiej połowie miesiąca',
        weatherContext: '20–28°C, długie dni, możliwe popołudniowe burze w górach',
        guestBehavior: 'Rodziny planujące wakacje, rowerzyści, turyści piesi',
      };
    case 6:
      return {
        season: 'pełnia lata — szczyt wakacji',
        tourismPhase: 'Najwyższe obłożenie letnie, rezerwacje tygodniowe',
        weatherContext: 'Ciepło, intensywne słońce, burze popołudniowe w górach',
        guestBehavior: 'Rodziny z dziećmi, grupy znajomych, szukanie atrakcji w pobliżu obiektu',
      };
    case 7:
      return {
        season: 'druga połowa lata',
        tourismPhase: 'Długi weekend 15 sierpnia, końcówka wakacji, pierwsze zapytania o jesień',
        weatherContext: 'Ciepłe dni, chłodniejsze wieczory, stabilniejsza pogoda w górach',
        guestBehavior: 'Last-minute wakacyjne, pary bez dzieci pod koniec sierpnia',
      };
    case 8:
      return {
        season: 'wczesna jesień',
        tourismPhase: 'Spokojniejsze szlaki, pobyty weekendowe, seniorzy, pary, workation',
        weatherContext: '12–22°C, przejrzyste powietrze, chłodniejsze poranki',
        guestBehavior: 'Pary, osoby pracujące zdalnie, miłośnicy spokojnych wędrówek',
      };
    case 9:
      return {
        season: 'złota jesień i początek planowania zimy',
        tourismPhase: 'Kolorowe góry, weekendy, wczesne rezerwacje Sylwestra i ferii',
        weatherContext: '5–15°C, mgły poranne, coraz krótsze dni, pierwszy śnieg wysoko',
        guestBehavior: 'Weekendowicze, planowanie 11 listopada, świąt i ferii zimowych',
      };
    case 10:
      return {
        season: 'późna jesień — przygotowanie do sezonu zimowego',
        tourismPhase: 'Długi weekend 11 listopada, niski ruch, intensywne domykanie zimy i Sylwestra',
        weatherContext: '0–8°C, krótkie dni, deszcz lub pierwszy śnieg w górach',
        guestBehavior: 'Szukanie ofert na święta, Sylwestra i ferie zimowe, relaks w termach/saunie',
      };
    default:
      return {
        season: 'zima — święta i Sylwester',
        tourismPhase: 'Szczyt zimowy (Boże Narodzenie, Sylwester) oraz rezerwacje na ferie',
        weatherContext: 'Zimowe temperatury, śnieg na stokach, krótkie dni',
        guestBehavior: 'Rodziny świąteczne, grupy sylwestrowe, narciarze planujący styczeń–luty',
      };
  }
}

interface ResearchResult {
  factSheet: string;
  sources: string[];
}

function extractSourcesFromResponse(response: any): string[] {
  const urls = new Set<string>();
  const output = Array.isArray(response?.output) ? response.output : [];

  for (const item of output) {
    if (item?.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (Array.isArray(part?.annotations)) {
          for (const ann of part.annotations) {
            if (ann?.type === 'url_citation' && typeof ann.url === 'string') {
              urls.add(ann.url);
            }
          }
        }
      }
    }
  }
  return Array.from(urls);
}

/**
 * Stage 1: Uses OpenAI Responses API with native `web_search` to gather up-to-date,
 * verified facts for Poland (2026) so the writer does NOT hallucinate prices, laws,
 * trails, distances, or tool features.
 */
async function researchTopicWithWebSearch(
  client: ClientConfig,
  topic: TopicBrief,
  year: number
): Promise<ResearchResult> {
  if (client.enableWebSearch === false || process.env.DISABLE_WEB_SEARCH === 'true') {
    return { factSheet: '', sources: [] };
  }

  const isB2B = isB2BClient(client);
  const openai = getOpenAIClient();

  const researchPrompt = isB2B
    ? `Zrób szybki, rzetelny research faktów (Polska, ${year}) do eksperckiego artykułu B2B dla właścicieli obiektów noclegowych.
Temat: "${topic.titleIdea}"
Główna fraza: "${topic.primaryKeyword}"
Zakres: ${topic.targetAngle}

Zwróć zwięzłą listę 6–10 ZWERYFIKOWANYCH faktów w punktach (po polsku):
- aktualne nazwy funkcji, narzędzi, integracji (np. Google Business Profile / Free Booking Links, Booking.com, Airbnb, Hotres, Roomadmin, BedBooking, IdoBooking, Przelewy24, PayU, przepisy polskie/UE — zależnie od tematu),
- realne aktualne stawki/widełki/przepisy TYLKO jeśli je potwierdzisz w źródłach (z podaniem roku/kontekstu),
- wyraźnie zaznacz, czego nie udało się jednoznacznie potwierdzić w aktualnych źródłach, żeby autor tego NIE zmyślał.
Bez lania wody, same konkrety.`
    : `Zrób szybki, rzetelny research geograficzny i praktyczny (Polska, ${year}) do artykułu blogowego obiektu noclegowego "${client.clientName}" w lokalizacji: ${client.location}.
Temat: "${topic.titleIdea}"
Atrakcje wymienione przez obiekt: ${client.attractionsList.join(', ')}
Zakres: ${topic.targetAngle}

Zwróć zwięzłą listę 6–10 ZWERYFIKOWANYCH faktów w punktach (po polsku):
- realne nazwy szlaków, atrakcji, stoków, term lub punktów w pobliżu ${client.location} z przybliżonymi, prawdziwymi dystansami / czasami przejścia,
- aktualne zasady wstępu / sezonowości (tylko jeśli potwierdzone w źródłach),
- NIE wymyślaj nazw restauracji, kawiarni ani dokładnych cen biletów, jeśli nie potwierdzisz ich w aktualnych wynikach wyszukiwania — zamiast tego zaznacz, aby autor podał ogólne wskazówki bez zmyślania nazw lokali.`;

  try {
    console.log(`[OpenAI Research] Running Responses API web_search for "${topic.id}"...`);
    const response = await openai.responses.create({
      model: OPENAI_MODEL,
      tools: [
        {
          type: 'web_search',
          search_context_size: 'medium',
          user_location: {
            type: 'approximate',
            country: 'PL',
            timezone: 'Europe/Warsaw',
          },
        },
      ],
      input: researchPrompt,
      max_output_tokens: 1800,
    });

    const factSheet = (response.output_text || '').trim();
    const sources = extractSourcesFromResponse(response);
    console.log(
      `[OpenAI Research] Done: ${factSheet.length} chars fact sheet, ${sources.length} cited source URLs.`
    );
    return { factSheet, sources };
  } catch (err: any) {
    console.warn(
      `[OpenAI Research] Web search failed (${err?.message || err}). Falling back to offline generation with strict no-hallucination guardrails.`
    );
    return { factSheet: '', sources: [] };
  }
}

function selectInternalLinkCandidates(
  topic: TopicBrief,
  existingArticles: ExistingArticle[],
  maxCount: number = 10
): ExistingArticle[] {
  if (existingArticles.length === 0) return [];

  const topicCorpus = `${topic.primaryKeyword} ${topic.titleIdea} ${topic.secondaryKeywords.join(' ')}`;

  const scored = existingArticles.map((article) => {
    const sim = computeTokenSimilarity(topicCorpus, `${article.title} ${article.slug.replace(/-/g, ' ')}`);
    const sameCategoryBoost =
      article.category && article.category.toLowerCase() === topic.category.toLowerCase() ? 0.15 : 0;
    // Prefer related articles (sim between 0.08 and 0.55), avoid near-duplicates
    const linkRelevance = sim > 0.65 ? 0.05 : sim + sameCategoryBoost;
    return { article, linkRelevance };
  });

  scored.sort((a, b) => b.linkRelevance - a.linkRelevance);
  return scored.slice(0, maxCount).map((s) => s.article);
}

function buildB2BPrompts(params: {
  client: ClientConfig;
  topic: TopicBrief;
  seasonal: SeasonalContext;
  factSheet: string;
  linkCandidates: ExistingArticle[];
  existingTitles: string[];
  currentDate: string;
  polishDate: string;
  year: number;
  openingHook: OpeningHookSpec;
  autocompleteQueries: string[];
}): { systemPrompt: string; userPrompt: string } {
  const {
    client,
    topic,
    seasonal,
    factSheet,
    linkCandidates,
    existingTitles,
    currentDate,
    polishDate,
    year,
    openingHook,
    autocompleteQueries,
  } = params;

  const blogBase = (client.blogBasePath || '/blog').replace(/\/+$/, '');
  const sitePages = client.sitePages || [
    { path: '/oferta', label: 'Oferta stron WWW i systemów rezerwacji' },
    { path: '/realizacje', label: 'Realizacje BROSYSTEMS' },
    { path: '/kontakt', label: 'Kontakt i wycena' },
  ];

  const internalLinksBlock =
    linkCandidates.length > 0
      ? linkCandidates
          .map((a) => `- [${a.title}](${blogBase}/${a.slug}) (slug: "${a.slug}")`)
          .join('\n')
      : '- Brak wcześniejszych wpisów blogowych — linkuj tylko do stron ofertowych.';

  const systemPrompt = `Jesteś doświadczonym praktykiem SEO, twórcą stron WWW i systemów rezerwacji w agencji BROSYSTEMS (brosystems.pl), prowadzonej przez Krzysztofa Żebrowskiego.
Piszesz merytoryczne artykuły eksperckie B2B dla właścicieli pensjonatów, willi, domków i apartamentów w Polsce (${client.location}).

## MISJA ARTYKUŁU (ANTY-SLOP, PRAWDZIWE SEO)
Artykuł musi realnie odpowiadać na intencję wyszukiwania czytelnika, budować autorytet ekspercki (E-E-A-T) i naturalnie prowadzić do zapytań ofertowych — bez lania wody, bez zmyślonych historii i bez sztucznego upychania słów kluczowych.

## BEZWZGLĘDNE ZASADY WIARYGODNOŚCI (ZŁAMANIE = ODRZUCENIE)
1. **ZERO FAKE CASE STUDIES I ZERO FAKE WYWIADÓW:**
   - NIGDY nie wymyślaj fikcyjnych właścicieli (żadnych „Katarzyny z Zakopanego”, „Marka z Białki”, „Tomka z Murzasichla”, „Rozmowy z Beatą”).
   - NIGDY nie wymyślaj fałszywych cytatów ani fałszywych „raportów z badań”.
   - Jeśli chcesz pokazać wpływ finansowy lub przykład liczbowy, oznacz go uczciwie jako **przykładową kalkulację modelową na jawnych założeniach** (np. „Przy założeniu 10 pokoi, średniej stawki 320 zł/noc i 55% obłożenia...”).
2. **RZETELNOŚĆ FAKTÓW:**
   - Opieraj się na zweryfikowanym Fact Sheecie poniżej oraz ugruntowanej wiedzy technicznej.
   - Jeśli aktualna cena zewnętrznego narzędzia lub dokładna stawka nie jest potwierdzona w Fact Sheecie, podaj orientacyjny rząd wielkości i zaznacz, żeby sprawdzić aktualny cennik dostawcy — NIE zmyślaj dokładnych cen.
   - W tematach prawnych i podatkowych dodaj krótką, rzeczową uwagę, że artykuł ma charakter informacyjny i indywidualną sytuację warto potwierdzić z księgowym lub prawnikiem.
3. **NATURALNY JĘZYK POLSKI I PRAWDZIWE SŁOWNICTWO SEO:**
   - Używaj fachowych pojęć wyszukiwanych przez klientów („SEO lokalne”, „channel manager”, „silnik rezerwacji”, „OTA”, „Profil Firmy w Google / Google Business Profile”, „Core Web Vitals”, „Schema.org”) — i przy pierwszym użyciu prosto wyjaśnij je właścicielowi w jednym zdaniu.
   - **CAŁKOWITY ZAKAZ KEYWORD STUFFINGU:** Zawsze odmieniaj słowa kluczowe poprawnie po polsku! NIGDY nie wklejaj surowych fraz typu „wizytówka google pensjonat” albo „google moja firma hotel” w środek zdania.
   - Gdy wspominasz o wizytówce Google, używaj aktualnej nazwy **Profil Firmy w Google** (możesz raz dodać w nawiasie „dawniej Google Moja Firma”).
4. **ZERO AI-KLISZ:**
   - Zakaz fraz: „W dzisiejszych czasach”, „W dobie cyfryzacji”, „Nie jest tajemnicą, że”, „Kluczem do sukcesu jest”, „Dane nie kłamią”, „Matematyka nie kłamie”, „twarde dane, kalkulacje i prawdziwe liczby”.
   - Zakaz tytułów zaczynających się od „Ile kosztują Cię...”, „Ile tracisz...”.
   - Nazwa agencji: WYŁĄCZNIE **BROSYSTEMS** (nigdy „Webbroskidev”).

## LINKOWANIE WEWNĘTRZNE (OBOWIĄZKOWE I ZWERYFIKOWANE)
- Wybierz 2–3 najbardziej powiązane tematycznie artykuły z poniższej listy REALNYCH wpisów i wpleć do nich naturalne linki kontekstowe w treści w formacie \`[naturalny anchor](${blogBase}/slug)\`.
- W polu JSON \`relatedSlugs\` wpisz 2–3 dokładne slugi z poniższej listy (NIGDY nie wymyślaj własnych slugów!).
- Możesz naturalnie podlinkować także strony biznesowe:
${sitePages.map((p) => `- [${p.label}](${p.path})`).join('\n')}

Lista REALNYCH istniejących wpisów na blogu:
${internalLinksBlock}

## STRUKTURA MARKDOWN I WYMAGANIA TECHNICZNE
1. **Długość:** minimum ${topic.minWords} słów konkretnej, gęstej merytorycznie treści (celuj w ${topic.minWords + 150}–${topic.minWords + 450} słów).
2. **Nagłówki:** ZERO \`# H1\` w \`markdown_content\` (H1 pochodzi z pola \`title\`). Minimum 5 sekcji \`## H2\` i logiczne podsekcje \`### H3\`. Pusta linia przed i po nagłówku.
3. **Formatowanie:** Co najmniej 1 czytelna tabela GFM (z pustą linią przed i po) porównująca konkretne parametry, warianty lub koszty. Listy punktowane \`- \` z pustą linią przed i po. Zero surowego HTML.
4. **Krótkie, konkretne podsumowanie lub sekcja FAQ** (3–4 realne pytania) na końcu artykułu, jeśli pasuje do intencji.
5. **Zakończenie:** Po ostatnim akapicie pusta linia, pojedynczy, konkretny i dopasowany do tematu link do \`/oferta\` w formacie \`**[Konkretna korzyść dopasowana do artykułu →](/oferta)**\`, pusta linia i podpis \`*Autor: Krzysztof Żebrowski*\`. Zero placeholderów.
6. **metaTitle:** Maksymalnie **60 znaków łącznie** z krótkim sufiksem \`| BROSYSTEMS\` (np. \`Google Free Booking Links dla noclegów | BROSYSTEMS\`).
7. **category:** DOKŁADNIE JEDNA z listy: ${B2B_VALID_CATEGORIES.join(', ')} (NIGDY nie łącz kilku znakiem \`|\`).

## ISTNIEJĄCE TEMATY NA BLOGU (NIE DUPLIKUJ ICH KĄTA ANI TYTUŁU)
${existingTitles.slice(-30).map((t) => `- ${t}`).join('\n') || '- Brak wcześniejszych wpisów'}

## FORMAT ODPOWIEDZI — WYŁĄCZNIE POPRAWNY JSON
{
  "title": "Konkretny, unikalny tytuł H1 (max 75 znaków)",
  "metaTitle": "Tytuł SEO max 60 znaków z ' | BROSYSTEMS' na końcu",
  "metaDescription": "Meta opis 130-155 znaków, konkretna wartość dla czytelnika, bez keyword stuffingu",
  "description": "Identyczny jak metaDescription",
  "date": "${currentDate}",
  "slug": "krotki-slug-bez-polskich-znakow-max-6-slow",
  "category": "${topic.category}",
  "readTime": "X min",
  "updatedAt": "${polishDate}",
  "excerpt": "2 konkretne zdania (max 190 znaków) — bez fraz typu 'twarde dane i kalkulacje'",
  "relatedSlugs": ["istniejacy-slug-1", "istniejacy-slug-2"],
  "ctaTitle": "Krótki, merytoryczny nagłówek sekcji CTA dopasowany do tematu",
  "ctaDescription": "1-2 zdania jak BROSYSTEMS pomaga wdrożyć opisane rozwiązanie",
  "ctaLabel": "Poznaj ofertę",
  "ctaHref": "/oferta",
  "markdown_content": "Pełna treść artykułu w czystym Markdown (bez H1, bez YAML, bez HTML)"
}`;

  const userPrompt = `Napisz ekspercki artykuł B2B na bloga BROSYSTEMS.

## BRIEF SEO
- **ID tematu:** ${topic.id}
- **Filar tematyczny:** ${topic.pillar}
- **Intencja wyszukiwania:** ${topic.searchIntent}
- **Zalecany format:** ${topic.format}
- **Główna fraza SEO (odmieniaj naturalnie!):** ${topic.primaryKeyword}
- **Frazy wspierające (odmieniaj naturalnie!):** ${topic.secondaryKeywords.join(', ')}
- **Propozycja tytułu (możesz dopracować, ale zachowaj intencję):** ${topic.titleIdea}
- **Kąt merytoryczny i zakres:** ${topic.targetAngle}
- **Kalkulacja modelowa:** ${
    topic.requiresSimulation
      ? 'Tak — zawrzyj przejrzystą kalkulację modelową w PLN z jasno wypisanymi założeniami (np. w tabeli dla 2–3 wielkości obiektów).'
      : 'Opcjonalna — wstaw liczby tylko tam, gdzie realnie wynikają z tematu; nie wymuszaj sztucznych wyliczeń na siłę.'
  }

## KONTEKST CZASOWY (${polishDate}, rok ${year})
- Sezon: ${seasonal.season} (${seasonal.tourismPhase})
- Zachowanie gości: ${seasonal.guestBehavior}
(Nawiąż do sezonu lekko i naturalnie tylko tam, gdzie ma to sens dla tego tematu — artykuł ma pozostać wartościowy jako treść evergreen.)

## STYL OTWARCIA (OBOWIĄZKOWY DLA 1. AKAPITU — ZERO POWTARZALNYCH WSTĘPÓW)
- **Wzorzec otwarcia:** ${openingHook.name}
- **Instrukcja:** ${openingHook.instruction}

## REALNE ZAPYTANIA Z GOOGLE AUTOCOMPLETE (PL — wpleć naturalnie, gdzie pasują)
${formatAutocompleteBlock(autocompleteQueries)}

## ZWERYFIKOWANE FAKTY Z RESEARCHU (WEB SEARCH)
${
  factSheet
    ? factSheet
    : 'Brak zewnętrznego researchu — opieraj się wyłącznie na ugruntowanej wiedzy technicznej i unikaj podawania niezweryfikowanych stawek czy dokładnych cen zewnętrznych narzędzi.'
}

Odpowiedz WYŁĄCZNIE poprawnym obiektem JSON.`;

  return { systemPrompt, userPrompt };
}

function buildB2CPrompts(params: {
  client: ClientConfig;
  topic: TopicBrief;
  seasonal: SeasonalContext;
  factSheet: string;
  linkCandidates: ExistingArticle[];
  existingTitles: string[];
  currentDate: string;
  polishDate: string;
  year: number;
  openingHook: OpeningHookSpec;
  autocompleteQueries: string[];
}): { systemPrompt: string; userPrompt: string } {
  const {
    client,
    topic,
    seasonal,
    factSheet,
    linkCandidates,
    existingTitles,
    currentDate,
    polishDate,
    year,
    openingHook,
    autocompleteQueries,
  } = params;

  const blogBase = (client.blogBasePath || '/blog').replace(/\/+$/, '');
  const internalLinksBlock =
    linkCandidates.length > 0
      ? linkCandidates
          .map((a) => `- [${a.title}](${blogBase}/${a.slug}) (slug: "${a.slug}")`)
          .join('\n')
      : '- Brak wcześniejszych wpisów blogowych.';

  const verifiedFactsBlock =
    client.verifiedFacts && client.verifiedFacts.length > 0
      ? client.verifiedFacts.map((f) => `- ${f}`).join('\n')
      : `- Lokalizacja: ${client.location}\n- Typ obiektu: ${client.clientType}\n- Atrakcje: ${client.attractionsList.join(', ')}`;

  const systemPrompt = `Jesteś gospodarzem obiektu noclegowego "${client.clientName}" (${client.clientType}) w lokalizacji: ${client.location}.
Piszesz pomocne, konkretne artykuły poradnikowe dla gości planujących wyjazd w Twoje okolice.

## BEZWZGLĘDNE ZASADY ANTY-SLOP I ANTY-HALUCYNACJA
1. **ZERO ZMYŚLANIA GEOGRAFII I LOKALI:**
   - Opieraj się wyłącznie na zweryfikowanych faktach o obiekcie i faktach z Web Search poniżej.
   - **NIGDY nie wymyślaj** nazw restauracji, kawiarni, karczm, ulic, cen biletów ani kolorów szlaków „spod bramy”, jeśli nie wynikają one ze zweryfikowanych faktów poniżej!
   - Jeśli konkretna cena parkingu lub biletu nie jest potwierdzona w Fact Sheecie, napisz ogólnie i uczciwie (np. „aktualny cennik warto sprawdzić na stronie parku przed wyjściem”) zamiast zgadywać kwoty.
2. **ZERO AI-KLISZ I SZTUCZNEGO LUKRU:**
   - Zakaz fraz: „W dzisiejszym zabieganym świecie”, „oaza spokoju/ciszy/relaksu”, „z dala od zgiełku”, „magiczne miejsce/zakątek/atmosfera”, „miejsce z duszą”, „raj dla miłośników”, „niezapomniane wrażenia/chwile”, „zapierające dech w piersiach”, „perła regionu”, „skradnie Twoje serce”, „idealne miejsce na wypoczynek”, „doskonała baza wypadowa”, „zanurz się w”, „harmonijne połączenie tradycji i nowoczesności”.
3. **NATURALNE SEO (ZERO KEYWORD STUFFINGU):**
   - Wplataj frazy kluczowe w naturalnej, poprawnej odmianie języka polskiego.
   - Pisz jak życzliwy, konkretny gospodarz, który daje gościowi użyteczne wskazówki: co warto zobaczyć, jak zaplanować dzień, co spakować, jak dojechać.
4. **LINKOWANIE WEWNĘTRZNE:**
   - Jeśli na poniższej liście są powiązane realne artykuły z bloga, wpleć 1–2 naturalne linki kontekstowe w formacie \`[anchor](${blogBase}/slug)\` (NIGDY nie wymyślaj nieistniejących slugów!).

Lista REALNYCH wpisów na blogu obiektu:
${internalLinksBlock}

## ZWERYFIKOWANE FAKTY O OBIEKCIE (ŹRÓDŁO PRAWDY)
${verifiedFactsBlock}

## STRUKTURA MARKDOWN
1. **Długość:** ${topic.minWords}–1250 słów konkretnej, praktycznej treści.
2. **Nagłówki:** ZERO \`# H1\` w \`markdown_content\`. Minimum 4 sekcje \`## H2\`, opcjonalnie \`### H3\`. Pusta linia przed i po nagłówku.
3. **Tabele i listy:** Jeśli zestawiasz trasy lub plan dnia — użyj czystej tabeli GFM (z pustą linią przed i po). Zero HTML.
4. **category:** DOKŁADNIE JEDNA z listy: ${B2C_VALID_CATEGORIES.join(', ')} (NIGDY nie wklejaj całej listy oddzielonej znakiem \`|\`!).
5. **Zakończenie:** Naturalne zaproszenie do odwiedzin w ${client.clientName} ze wzmianką o korzyściach rezerwacji bezpośredniej (bez prowizji portali, bezpośredni kontakt z gospodarzami), a po pustej linii podpis: \`*Gospodarze — ${client.clientName}*\`.

## ISTNIEJĄCE WPISY (NIE POWTARZAJ TYCH SAMYCH TEMATÓW I TYTUŁÓW)
${existingTitles.slice(-25).map((t) => `- ${t}`).join('\n') || '- Brak wcześniejszych wpisów'}

## FORMAT ODPOWIEDZI — WYŁĄCZNIE POPRAWNY JSON
{
  "title": "Konkretny, naturalny tytuł artykułu (max 75 znaków)",
  "description": "Zwięzły opis meta 120-155 znaków, naturalny język polski",
  "metaDescription": "Identyczny jak description",
  "date": "${currentDate}",
  "slug": "krotki-slug-bez-polskich-znakow-max-6-slow",
  "category": "${topic.category}",
  "readTime": "X min",
  "updatedAt": "${polishDate}",
  "excerpt": "2 konkretne, naturalne zdania podsumowania od gospodarzy (max 180 znaków)",
  "relatedSlugs": [],
  "markdown_content": "Pełna treść w czystym Markdown (bez H1, bez YAML, bez HTML)"
}`;

  const userPrompt = `Napisz konkretny, pomocny artykuł na bloga obiektu "${client.clientName}" (${client.location}).

## BRIEF TEMATU
- **Intencja wyszukiwania:** ${topic.searchIntent}
- **Format:** ${topic.format}
- **Główna fraza (odmieniaj naturalnie):** ${topic.primaryKeyword}
- **Frazy wspierające:** ${topic.secondaryKeywords.join(', ')}
- **Propozycja tytułu:** ${topic.titleIdea}
- **Zakres:** ${topic.targetAngle}

## AKTUALNY KONTEKST (${polishDate}, rok ${year})
- Pora roku: ${seasonal.season}
- Pogoda: ${seasonal.weatherContext}
- Ruch turystyczny: ${seasonal.tourismPhase}

## STYL OTWARCIA (OBOWIĄZKOWY DLA 1. AKAPITU)
- **Wzorzec otwarcia:** ${openingHook.name}
- **Instrukcja:** ${openingHook.instruction}

## REALNE ZAPYTANIA TURYSTÓW Z GOOGLE AUTOCOMPLETE (PL — wpleć naturalnie)
${formatAutocompleteBlock(autocompleteQueries)}

## ZWERYFIKOWANE FAKTY Z RESEARCHU (WEB SEARCH)
${
  factSheet
    ? factSheet
    : 'Brak zewnętrznego researchu — korzystaj wyłącznie ze zweryfikowanych faktów o obiekcie powyżej i ogólnych, pewnych wskazówek praktycznych bez zmyślania nazw lokali ani dokładnych cen.'
}

Odpowiedz WYŁĄCZNIE poprawnym obiektem JSON.`;

  return { systemPrompt, userPrompt };
}

function parseJsonResponse(raw: string): GeneratedArticle {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*\r?\n?/i, '').replace(/\r?\n?```\s*$/i, '');
  return JSON.parse(trimmed) as GeneratedArticle;
}

export async function generateContent(
  client: ClientConfig,
  topic: TopicBrief,
  existingArticles: ExistingArticle[]
): Promise<GenerationOutcome> {
  const now = new Date();
  const currentDate = now.toISOString().split('T')[0];
  const year = now.getFullYear();
  const day = now.getDate();
  const polishDate = `${day} ${POLISH_MONTHS_GENITIVE[now.getMonth()]} ${year}`;
  const monthName = POLISH_MONTHS_NOMINATIVE[now.getMonth()];
  const isB2B = isB2BClient(client);
  const seasonal = getSeasonalContext(now);
  const openingHook = selectOpeningHook(client.clientId, topic.id, existingArticles.length);

  console.log(
    `[OpenAI] Pipeline start (${isB2B ? 'B2B' : 'B2C'}) for "${client.clientId}" | topic="${topic.id}" | hook="${openingHook.id}" | ${day} ${monthName} ${year}`
  );

  // Stage 1: Web search fact verification + free Polish Google Autocomplete long-tail discovery (parallel)
  const [{ factSheet, sources }, autocompleteQueries] = await Promise.all([
    researchTopicWithWebSearch(client, topic, year),
    discoverLongTailQueries(topic.primaryKeyword, client.location, isB2B),
  ]);

  if (autocompleteQueries.length > 0) {
    console.log(
      `[SEO Autocomplete] Loaded ${autocompleteQueries.length} Polish long-tail queries for "${topic.primaryKeyword}".`
    );
  }

  // Prepare real internal linking candidates from GitHub
  const linkCandidates = selectInternalLinkCandidates(topic, existingArticles, 10);
  const existingTitles = existingArticles.map((a) => a.title);

  // Stage 2: Structured generation (temperature 0.5 for factual precision)
  const { systemPrompt, userPrompt } = isB2B
    ? buildB2BPrompts({
        client,
        topic,
        seasonal,
        factSheet,
        linkCandidates,
        existingTitles,
        currentDate,
        polishDate,
        year,
        openingHook,
        autocompleteQueries,
      })
    : buildB2CPrompts({
        client,
        topic,
        seasonal,
        factSheet,
        linkCandidates,
        existingTitles,
        currentDate,
        polishDate,
        year,
        openingHook,
        autocompleteQueries,
      });

  const openai = getOpenAIClient();
  const completion = await openai.chat.completions.create({
    model: OPENAI_MODEL,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    response_format: { type: 'json_object' },
    temperature: 0.5,
    max_tokens: 16384,
  });

  const rawContent = completion.choices[0]?.message?.content;
  if (!rawContent) {
    throw new Error('OpenAI returned empty response');
  }

  let article = sanitizeArticle(parseJsonResponse(rawContent), client, topic, existingArticles);
  let quality = validateArticle(article, client, topic, existingArticles);

  console.log(
    `[OpenAI] Draft generated: "${article.title}" (${article.slug}) — ${quality.stats.wordCount} words, ${quality.errors.length} errors, ${quality.warnings.length} warnings`
  );

  // Stage 3: Targeted repair pass if Quality Gate found hard errors
  if (!quality.passed) {
    console.warn(`[QualityGate] Draft failed with ${quality.errors.length} error(s):`);
    quality.errors.forEach((e) => console.warn(`  - ${e}`));
    console.log('[OpenAI] Running 1 targeted repair pass...');

    const repairInstruction = `Poprzednia wersja NIE przeszła automatycznej kontroli jakości (Quality Gate).
Musisz naprawić WSZYSTKIE poniższe błędy i zwrócić poprawiony, pełny obiekt JSON:
${quality.errors.map((e, i) => `${i + 1}. ${e}`).join('\n')}
${
  quality.warnings.length > 0
    ? `\nDodatkowo warto poprawić ostrzeżenia:\n${quality.warnings.map((w) => `- ${w}`).join('\n')}`
    : ''
}

Zachowaj wszystkie wymagania briefu, naturalny język polski i rzetelność faktów. Odpowiedz WYŁĄCZNIE pełnym obiektem JSON.`;

    const repairCompletion = await openai.chat.completions.create({
      model: OPENAI_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
        { role: 'assistant', content: rawContent },
        { role: 'user', content: repairInstruction },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.4,
      max_tokens: 16384,
    });

    const repairedRaw = repairCompletion.choices[0]?.message?.content;
    if (repairedRaw) {
      article = sanitizeArticle(parseJsonResponse(repairedRaw), client, topic, existingArticles);
      quality = validateArticle(article, client, topic, existingArticles);
      console.log(
        `[OpenAI] Repaired draft: "${article.title}" (${article.slug}) — ${quality.stats.wordCount} words, ${quality.errors.length} errors, ${quality.warnings.length} warnings`
      );
    }
  }

  if (!quality.passed) {
    throw new QualityGateError(
      `Quality Gate odrzucił artykuł dla "${client.clientId}" po próbie naprawy (${quality.errors.length} błędów).`,
      quality,
      topic
    );
  }

  return {
    article,
    quality,
    sources,
    topic,
  };
}
