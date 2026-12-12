import OpenAI from 'openai';
import {
  ClientConfig,
  InternalLinkTarget,
  PublishedPostSummary,
  SeoBrief,
  TopicSelection,
} from '../types';
import { SeasonalContext } from './seasonal';
import { computeStemSimilarity, pickInternalLinkCandidates } from './taxonomy';

/**
 * Stage 1: SEO Strategist
 * Plans a unique, high-intent SEO article brief BEFORE writing begins,
 * grounded in real GitHub repo articles, Google Autocomplete long-tail queries,
 * and strict anti-cannibalization rules.
 */
export async function buildSeoBrief(params: {
  openai: OpenAI;
  client: ClientConfig;
  isB2B: boolean;
  selection: TopicSelection;
  seasonal: SeasonalContext;
  autocompleteSuggestions: string[];
  existingPosts: PublishedPostSummary[];
  pastTitles: string[];
  date: Date;
}): Promise<SeoBrief> {
  const {
    openai,
    client,
    isB2B,
    selection,
    seasonal,
    autocompleteSuggestions,
    existingPosts,
    pastTitles,
    date,
  } = params;

  const blogBasePath = client.blogBasePath || '/blog';
  const linkCandidates = pickInternalLinkCandidates(
    selection.cluster,
    selection.focusKeyword,
    existingPosts,
    blogBasePath,
    5
  );

  // Deduplicated recent titles for cannibalization guard
  const recentExistingTitles = Array.from(
    new Set([
      ...pastTitles,
      ...existingPosts.map(p => p.title),
    ])
  ).slice(0, 45);

  const year = date.getFullYear();
  const monthNames = [
    'styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec',
    'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień',
  ];
  const monthName = monthNames[date.getMonth()];

  const strategistSystemPrompt = isB2B
    ? `Jesteś starszym strategiem SEO (Senior SEO Strategist) specjalizującym się w branży hospitality / obiektów noclegowych w Polsce dla agencji BROSYSTEMS (brosystems.pl).
Twoim zadaniem jest zaplanowanie JEDNEGO precyzyjnego briefu artykułu SEO, który:
1. Ma wyraźną intencję wyszukiwania (search intent) i odpowiada na realne zapytania właścicieli pensjonatów, willi, domków i apartamentów.
2. NIE kanibalizuje i NIE powtarza żadnego z istniejących artykułów z listy.
3. Całkowicie zakazuje zmyślonych case studies (np. „Jak Katarzyna z Zakopanego...”) i fikcyjnych wywiadów. Jeśli temat wymaga liczb, planujesz uczciwą, modelową kalkulację (np. obiekt 4 domki / 10 pokoi / 20 pokoi).
4. Zwraca WYŁĄCZNIE poprawny JSON zgodny ze schematem.`
    : `Jesteś strategiem lokalnego SEO dla obiektu noclegowego "${client.clientName}" (${client.clientType}, lokalizacja: ${client.location}).
Twoim zadaniem jest zaplanowanie JEDNEGO konkretnego briefu artykułu SEO na bloga obiektu, który:
1. Celuje w realną frazę długiego ogona wpisywaną przez turystów szukających wyjazdu lub noclegu w tym regionie.
2. Koncentruje się na JEDNYM konkretnym kącie/temacie zamiast ogólnikowego „przeglądu szlaków w tym miesiącu”.
3. NIE kanibalizuje i NIE powtarza żadnego istniejącego artykułu z listy.
4. Ma autentyczny, praktyczny ton gospodarza (zero marketingowego slopu).
5. Zwraca WYŁĄCZNIE poprawny JSON zgodny ze schematem.`;

  const strategistUserPrompt = `Zaplanuj szczegółowy brief SEO na ${monthName} ${year}.

KLIENT:
- Nazwa: ${client.clientName}
- Typ: ${client.clientType}
- Lokalizacja: ${client.location}
- Atrakcje / wyróżniki: ${client.attractionsList.join(' | ')}
- Kluczowe frazy klienta: ${client.keywords.join(' | ')}

WYBRANY KLASTER I KIERUNEK:
- Filar SEO: ${selection.cluster.pillarName} (${selection.cluster.pillarId})
- Klaster: ${selection.cluster.id}
- Rdzeń tematu: ${selection.cluster.topicPrompt}
- Kategoria: ${selection.cluster.category}
- Intencja wyszukiwania: ${selection.cluster.intent}
- Fraza startowa: ${selection.focusKeyword}
- Format artykułu: ${selection.format.name} (${selection.format.id}) — ${selection.format.instruction}
- Styl otwarcia (Opening Hook): ${selection.openingHook.name} — ${selection.openingHook.instruction}

PODPOWIEDZI Z GOOGLE AUTOCOMPLETE (realne wyszukiwania Polaków):
${autocompleteSuggestions.length > 0 ? autocompleteSuggestions.map(s => `- ${s}`).join('\n') : '(brak wyników — dobierz realne polskie frazy długiego ogona samodzielnie)'}

KONTEKST KALENDARZOWY (użyj naturalnie, tylko jeśli pasuje do tematu — NIE rób sztucznego wstępu o miesiącu!):
- Sezon: ${seasonal.season}
- Horyzont planowania gości: ${seasonal.planningHorizon}
- Nadchodzące: ${seasonal.upcomingEvents.join(', ')}

DOSTĘPNE ISTNIEJĄCE ARTYKUŁY DO LINKOWANIA WEWNĘTRZNEGO (wybierz 1–3 najbardziej pasujące; NIGDY nie wymyślaj własnych slugów!):
${linkCandidates.length > 0 ? linkCandidates.map(c => `- slug: "${c.slug}" | tytuł: "${c.title}" | url: "${c.urlPath}"`).join('\n') : '(brak istniejących artykułów do linkowania)'}

ISTNIEJĄCE ARTYKUŁY NA BLOGU — ZAKAZ POWTARZANIA TEMATU LUB PODOBNEGO TYTUŁU:
${recentExistingTitles.length > 0 ? recentExistingTitles.map(t => `- "${t}"`).join('\n') : '(brak wcześniejszych artykułów)'}

ZWRÓĆ WYŁĄCZNIE JSON:
{
  "workingTitle": "Konkretny, unikalny tytuł SEO 45–68 znaków (bez zakazanych wzorców 'Ile tracisz', bez fikcyjnych osób, bez powtarzania istniejących tytułów)",
  "primaryKeyword": "Główna fraza kluczowa (2–5 słów po polsku, naturalna)",
  "secondaryKeywords": ["3–5 fraz wspierających / LSI"],
  "longTailQuestions": ["2–4 realne pytania z Google, na które odpowie artykuł"],
  "targetAudience": "Konkretny odbiorca (np. właściciel 4–12 domków na wynajem / rodzina z dziećmi planująca 3-dniowy wyjazd)",
  "uniqueAngle": "1–2 zdania co dokładnie wyróżnia ten artykuł i jaką konkretną decyzję pomaga podjąć",
  "h2Outline": ["5 do 7 konkretnych, merytorycznych nagłówków H2 dopasowanych do wybranego formatu i intencji"],
  "concreteDetailsToInclude": ["4–6 konkretnych liczb, kryteriów, nazw miejsc, czasów lub tabel, które muszą znaleźć się w tekście"],
  "selectedInternalLinkSlugs": ["0–3 dokładnie przepisane slugi z listy dostępnych artykułów do linkowania wewnętrznego"],
  "differentiationNote": "1 krótkie zdanie dlaczego ten temat nie dubluje żadnego z istniejących artykułów"
}`;

  try {
    const response = await openai.chat.completions.create({
      model: 'gpt-4.1-mini',
      messages: [
        { role: 'system', content: strategistSystemPrompt },
        { role: 'user', content: strategistUserPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.7,
      max_tokens: 1800,
    });

    const raw = response.choices[0]?.message?.content;
    if (!raw) {
      throw new Error('Empty strategist response');
    }

    const parsed = JSON.parse(raw);

    // Whitelist internal link slugs strictly against real repo slugs
    const candidateMap = new Map(linkCandidates.map(c => [c.slug, c]));
    const selectedSlugs: string[] = Array.isArray(parsed.selectedInternalLinkSlugs)
      ? parsed.selectedInternalLinkSlugs.filter((s: unknown): s is string => typeof s === 'string' && candidateMap.has(s))
      : [];

    // Fallback to top 2 candidates if strategist returned none and repo has posts
    const finalLinkSlugs =
      selectedSlugs.length > 0
        ? selectedSlugs.slice(0, 3)
        : linkCandidates.slice(0, 2).map(c => c.slug);

    const internalLinks: InternalLinkTarget[] = finalLinkSlugs
      .map(slug => candidateMap.get(slug))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .map(c => ({
        slug: c.slug,
        title: c.title,
        urlPath: c.urlPath,
        anchorSuggestion: c.title,
      }));

    // Verify workingTitle isn't a near-duplicate; if it is, note it clearly for the writer
    let workingTitle = String(parsed.workingTitle || selection.cluster.topicPrompt).trim();
    const maxSim = recentExistingTitles.reduce(
      (max, existing) => Math.max(max, computeStemSimilarity(workingTitle, existing)),
      0
    );
    if (maxSim >= 0.5) {
      console.warn(`[SEO Strategist] Working title "${workingTitle}" had high similarity (${(maxSim * 100).toFixed(0)}%) — writer will diversify angle.`);
    }

    return {
      pillarId: selection.cluster.pillarId,
      pillarName: selection.cluster.pillarName,
      clusterId: selection.cluster.id,
      category: selection.cluster.category,
      workingTitle,
      primaryKeyword: String(parsed.primaryKeyword || selection.focusKeyword).trim(),
      secondaryKeywords: Array.isArray(parsed.secondaryKeywords)
        ? parsed.secondaryKeywords.slice(0, 5).map(String)
        : selection.cluster.seedKeywords,
      longTailQuestions: Array.isArray(parsed.longTailQuestions)
        ? parsed.longTailQuestions.slice(0, 4).map(String)
        : autocompleteSuggestions.slice(0, 3),
      searchIntent: selection.cluster.intent,
      formatId: selection.format.id,
      formatName: selection.format.name,
      openingHookId: selection.openingHook.id,
      targetAudience: String(parsed.targetAudience || (isB2B ? 'Właściciele pensjonatów, willi i domków' : 'Turyści planujący pobyt')).trim(),
      uniqueAngle: String(parsed.uniqueAngle || selection.cluster.topicPrompt).trim(),
      h2Outline: Array.isArray(parsed.h2Outline) && parsed.h2Outline.length >= 4
        ? parsed.h2Outline.slice(0, 7).map(String)
        : [],
      concreteDetailsToInclude: Array.isArray(parsed.concreteDetailsToInclude)
        ? parsed.concreteDetailsToInclude.slice(0, 6).map(String)
        : [],
      internalLinks,
      targetWordCount: isB2B ? 1350 : 1050,
      differentiationNote: String(parsed.differentiationNote || 'Nowy kąt w ramach wybranego klastra SEO.').trim(),
    };
  } catch (err: any) {
    console.warn(`[SEO Strategist] Fallback brief due to error: ${err?.message || err}`);
    const fallbackLinks: InternalLinkTarget[] = linkCandidates.slice(0, 2).map(c => ({
      slug: c.slug,
      title: c.title,
      urlPath: c.urlPath,
      anchorSuggestion: c.title,
    }));

    return {
      pillarId: selection.cluster.pillarId,
      pillarName: selection.cluster.pillarName,
      clusterId: selection.cluster.id,
      category: selection.cluster.category,
      workingTitle: selection.cluster.topicPrompt.slice(0, 68),
      primaryKeyword: selection.focusKeyword,
      secondaryKeywords: selection.cluster.seedKeywords,
      longTailQuestions: autocompleteSuggestions.slice(0, 3),
      searchIntent: selection.cluster.intent,
      formatId: selection.format.id,
      formatName: selection.format.name,
      openingHookId: selection.openingHook.id,
      targetAudience: isB2B ? 'Właściciele pensjonatów, willi i domków' : `Goście planujący pobyt w ${client.location}`,
      uniqueAngle: selection.cluster.topicPrompt,
      h2Outline: [],
      concreteDetailsToInclude: [],
      internalLinks: fallbackLinks,
      targetWordCount: isB2B ? 1350 : 1050,
      differentiationNote: selection.selectionReason,
    };
  }
}
