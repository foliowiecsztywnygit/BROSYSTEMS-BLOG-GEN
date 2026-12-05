import fs from 'fs/promises';
import path from 'path';
import { ClientConfig, isB2BClient } from './config';
import { ExistingArticle } from './github';
import { HistoryEntry } from './history';

export type SearchIntent = 'commercial' | 'comparison' | 'howto' | 'informational';

export interface TopicBrief {
  id: string;
  pillar: string;
  category: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  searchIntent: SearchIntent;
  format: string;
  titleIdea: string;
  targetAngle: string;
  minWords: number;
  requiresSimulation?: boolean;
  seasonalMonths?: number[];
}

const POLISH_STOP_WORDS = new Set([
  'dla', 'jak', 'czy', 'nie', 'sie', 'się', 'oraz', 'przez', 'przy', 'pod', 'nad', 'bez',
  'jest', 'jako', 'ktory', 'ktore', 'ktora', 'ktorych', 'twoj', 'twoja', 'twoje', 'twoich',
  'warto', 'mozna', 'można', 'przed', 'poza', 'rok', 'roku', '2025', '2026', '2027',
  'obiekt', 'obiektu', 'obiektow', 'noclegowy', 'noclegowego', 'noclegi', 'nocleg',
  'pensjonat', 'pensjonatu', 'pensjonatow', 'hotel', 'hotelu', 'domki', 'domkow', 'domek',
  'poradnik', 'przewodnik', 'praktyczny', 'kompletny', 'checklista', 'checklist', 'krok', 'kroku',
]);

export function normalizePolishText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractMeaningfulTokens(text: string): string[] {
  return normalizePolishText(text)
    .split(' ')
    .filter((token) => token.length >= 3 && !POLISH_STOP_WORDS.has(token));
}

export function computeTokenSimilarity(a: string, b: string): number {
  const tokensA = new Set(extractMeaningfulTokens(a));
  const tokensB = new Set(extractMeaningfulTokens(b));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) {
      intersection++;
    } else {
      // Stem-like prefix match for Polish inflection (first 5+ chars)
      if (t.length >= 5) {
        const prefix = t.slice(0, 5);
        for (const tb of tokensB) {
          if (tb.length >= 5 && tb.startsWith(prefix)) {
            intersection += 0.8;
            break;
          }
        }
      }
    }
  }

  const minSize = Math.min(tokensA.size, tokensB.size);
  const unionSize = tokensA.size + tokensB.size - Math.min(intersection, minSize);
  const jaccard = unionSize > 0 ? intersection / unionSize : 0;
  const overlap = minSize > 0 ? intersection / minSize : 0;

  return Math.max(jaccard, overlap * 0.85);
}

/**
 * Checks whether a candidate topic is already covered by existing articles or history.
 * Returns a coverage score in [0, 1] where >= 0.45 means likely already covered.
 */
export function computeTopicCoverageScore(
  topic: TopicBrief,
  existingArticles: ExistingArticle[],
  history: HistoryEntry[]
): { score: number; matchedTitle?: string } {
  // Exact topicId match in history = 100% covered
  const exactHistory = history.find((h) => h.topicId && h.topicId === topic.id);
  if (exactHistory) {
    return { score: 1.0, matchedTitle: exactHistory.title };
  }

  const candidateCorpus = [
    topic.primaryKeyword,
    topic.titleIdea,
    ...topic.secondaryKeywords.slice(0, 2),
  ].join(' ');

  let maxScore = 0;
  let matchedTitle: string | undefined;

  const existingEntries = [
    ...existingArticles.map((a) => ({ title: a.title, slug: a.slug })),
    ...history.map((h) => ({ title: h.title, slug: h.slug || '' })),
  ];

  for (const item of existingEntries) {
    const itemText = `${item.title} ${item.slug.replace(/-/g, ' ')}`;
    const primarySim = computeTokenSimilarity(topic.primaryKeyword, itemText);
    const titleSim = computeTokenSimilarity(topic.titleIdea, itemText);
    const corpusSim = computeTokenSimilarity(candidateCorpus, itemText);
    const combined = Math.max(primarySim, titleSim, corpusSim);

    if (combined > maxScore) {
      maxScore = combined;
      matchedTitle = item.title;
    }
  }

  return { score: maxScore, matchedTitle };
}

async function loadBacklogFile(topicsFile: string): Promise<TopicBrief[]> {
  const fullPath = path.resolve(process.cwd(), topicsFile);
  const raw = await fs.readFile(fullPath, 'utf-8');
  return JSON.parse(raw) as TopicBrief[];
}

/**
 * Generates a structured B2C SEO backlog based on REAL tourist search intents
 * anchored to the client's actual location, property type, attractions, and keywords.
 */
export function buildB2CTopicBacklog(client: ClientConfig): TopicBrief[] {
  const loc = client.location;
  const attractions = client.attractionsList.join(', ');
  const kwList = client.keywords;
  const mainKw = kwList[0] || `noclegi ${loc}`;
  const secondKw = kwList[1] || mainKw;

  return [
    {
      id: `${client.clientId}-dojazd-parking-logistyka`,
      pillar: 'praktyczne',
      category: 'Praktyczne porady',
      primaryKeyword: `dojazd i parking ${loc}`,
      secondaryKeywords: [mainKw, `jak dojechać ${loc}`, 'parking blisko szlaków'],
      searchIntent: 'informational',
      format: 'poradnik-praktyczny',
      titleIdea: `Dojazd i parkowanie w okolicy ${loc} — praktyczny poradnik przed przyjazdem`,
      targetAngle: `Konkretne wskazówki jak zaplanować dojazd (samochodem i komunikacją), kiedy unikać korków na głównych trasach, jak działa parkowanie przy pobliskich atrakcjach (${attractions}) i o czym pamiętać w aktualnej porze roku.`,
      minWords: 850,
    },
    {
      id: `${client.clientId}-rodziny-z-dziecmi`,
      pillar: 'dla-kogo',
      category: 'Przewodnik po okolicy',
      primaryKeyword: `${loc} z dziećmi noclegi i atrakcje`,
      secondaryKeywords: [mainKw, 'rodzinny wyjazd w góry', 'łatwe trasy z dziećmi'],
      searchIntent: 'commercial',
      format: 'przewodnik-rodzinny',
      titleIdea: `Wyjazd z dziećmi w okolice ${loc} — sprawdzone trasy, atrakcje i praktyczny plan na weekend`,
      targetAngle: `Trasy i miejsca przyjazne rodzinom (czas przejścia, nawierzchnia pod wózek/nosidło, krótkie spacery), dopasowane do bliskości obiektu ${client.clientName} (${client.clientType}) oraz realnych atrakcji: ${attractions}.`,
      minWords: 900,
    },
    {
      id: `${client.clientId}-co-robic-w-deszczu`,
      pillar: 'praktyczne',
      category: 'Praktyczne porady',
      primaryKeyword: `co robić w ${loc} gdy pada deszcz`,
      secondaryKeywords: ['atrakcje na niepogodę w górach', secondKw, 'termy i muzea w okolicy'],
      searchIntent: 'informational',
      format: 'poradnik-praktyczny',
      titleIdea: `Co robić w okolicy ${loc}, gdy w górach pada deszcz — plan awaryjny bez nudy`,
      targetAngle: `Sprawdzone, realne opcje na deszczowy dzień w regionie (termy, muzea regionalne, krótkie spacery, relaks na miejscu w ${client.clientType}). Zweryfikuj realne obiekty w pobliżu przez web search — żadnych zmyślonych lokali.`,
      minWords: 850,
    },
    {
      id: `${client.clientId}-weekend-bez-tlumow`,
      pillar: 'szlaki',
      category: 'Atrakcje i szlaki',
      primaryKeyword: `spokojny weekend ${loc} bez tłumów`,
      secondaryKeywords: [mainKw, 'mniej znane szlaki w okolicy', 'weekend w górach plan'],
      searchIntent: 'informational',
      format: 'plan-pobytu',
      titleIdea: `Weekend w okolicy ${loc} bez tłumów — jak zaplanować 3 dni, żeby naprawdę odpocząć`,
      targetAngle: `Konkretny plan piątek–niedziela z podpowiedziami o której wyjść na szlak, które pory dnia są najspokojniejsze i jak połączyć pobliskie atrakcje (${attractions}) z odpoczynkiem w ${client.clientName}.`,
      minWords: 900,
    },
    {
      id: `${client.clientId}-zima-narty-ferie`,
      pillar: 'sezon-zima',
      category: 'Zima w górach',
      primaryKeyword: `ferie zimowe i narty ${loc}`,
      secondaryKeywords: [mainKw, 'stoki narciarskie w pobliżu', 'noclegi blisko wyciągu'],
      searchIntent: 'commercial',
      format: 'przewodnik-sezonowy',
      titleIdea: `Ferie zimowe i narty w okolicy ${loc} — najbliższe stoki, dojazd i przygotowanie na wyjazd`,
      targetAngle: `Przegląd realnych stacji narciarskich w zasięgu krótkiego dojazdu od ${client.clientName} (dla początkujących i rodzin), przygotowanie auta (łańcuchy, zimówki) oraz relaks po stoku.`,
      minWords: 900,
      seasonalMonths: [10, 11, 0, 1],
    },
    {
      id: `${client.clientId}-lato-szlaki-wakacje`,
      pillar: 'sezon-lato',
      category: 'Atrakcje i szlaki',
      primaryKeyword: `wakacje i szlaki na lato ${loc}`,
      secondaryKeywords: [secondKw, 'najlepsze trasy piesze latem', 'wyjazd wakacyjny góry'],
      searchIntent: 'commercial',
      format: 'przewodnik-sezonowy',
      titleIdea: `Wakacje w okolicy ${loc} — najciekawsze trasy piesze i jak uniknąć upału oraz kolejek`,
      targetAngle: `Konkretne propozycje wycieczek na lato (krótka, średnia, całodniowa) z realnymi czasami przejścia zweryfikowanymi przez web search, godzinami wyjścia i zasadami bezpieczeństwa przy burzach.`,
      minWords: 900,
      seasonalMonths: [4, 5, 6, 7],
    },
    {
      id: `${client.clientId}-jesien-w-gorach`,
      pillar: 'sezon-jesien',
      category: 'Atrakcje i szlaki',
      primaryKeyword: `jesień w górach ${loc} szlaki`,
      secondaryKeywords: [mainKw, 'złota jesień w górach noclegi', 'co spakować jesienią w góry'],
      searchIntent: 'informational',
      format: 'przewodnik-sezonowy',
      titleIdea: `Jesień w okolicy ${loc} — najlepsze trasy widokowe i jak się ubrać na zmienne warunki`,
      targetAngle: `Dlaczego wrzesień i październik to najlepszy czas na spokojne wędrówki w tym regionie, które szlaki są najładniejsze jesienią, jak szybko robi się ciemno (czołówka!) i jakie warstwy ubrań zabrać.`,
      minWords: 850,
      seasonalMonths: [8, 9, 10],
    },
    {
      id: `${client.clientId}-wiosna-majowka-dlugi-weekend`,
      pillar: 'sezon-wiosna',
      category: 'Przewodnik po okolicy',
      primaryKeyword: `majówka i wiosna ${loc} noclegi`,
      secondaryKeywords: [mainKw, 'długi weekend w górach', 'wiosenne spacery w górach'],
      searchIntent: 'commercial',
      format: 'przewodnik-sezonowy',
      titleIdea: `Wiosna i majówka w okolicy ${loc} — warunki na szlakach i pomysły na aktywny długi weekend`,
      targetAngle: `Realne warunki wiosenne w tym pasmie górskim (niżej zielono, wyżej może leżeć śnieg/błoto), które trasy są bezpieczne wiosną i jak zaplanować długi weekend z noclegiem w ${client.clientName}.`,
      minWords: 850,
      seasonalMonths: [2, 3, 4],
    },
    {
      id: `${client.clientId}-trasy-rowerowe`,
      pillar: 'aktywnosc',
      category: 'Atrakcje i szlaki',
      primaryKeyword: `trasy rowerowe w okolicy ${loc}`,
      secondaryKeywords: [secondKw, 'rowerem po górach', 'wypożyczalnie rowerów elektrycznych'],
      searchIntent: 'informational',
      format: 'poradnik-tras',
      titleIdea: `Rowerem po okolicy ${loc} — sprawdzone trasy dla rodzin i miłośników e-bike`,
      targetAngle: `Realne trasy rowerowe w pobliżu obiektu (dystans, typ nawierzchni, stopień trudności), podpowiedzi dotyczące rowerów elektrycznych i przechowywania sprzętu podczas pobytu.`,
      minWords: 850,
      seasonalMonths: [3, 4, 5, 6, 7, 8, 9],
    },
    {
      id: `${client.clientId}-workation-praca-zdalna`,
      pillar: 'dla-kogo',
      category: 'Praktyczne porady',
      primaryKeyword: `workation w górach ${loc}`,
      secondaryKeywords: [mainKw, 'praca zdalna z gór poza sezonem', 'dłuższy pobyt w górach'],
      searchIntent: 'commercial',
      format: 'poradnik-praktyczny',
      titleIdea: `Workation w okolicy ${loc} — jak połączyć pracę zdalną z codziennym wyjściem na szlak`,
      targetAngle: `Praktyczny poradnik dla osób pracujących zdalnie: jak zaplanować rytm dnia (krótki spacer przed pracą albo po 16:00), zalety wyjazdu w tygodniu poza szczytem sezonu i na co zwrócić uwagę wybierając ${client.clientType}.`,
      minWords: 850,
      seasonalMonths: [2, 3, 4, 8, 9, 10],
    },
    {
      id: `${client.clientId}-co-spakowac-wyjazd`,
      pillar: 'praktyczne',
      category: 'Praktyczne porady',
      primaryKeyword: `co spakować na wyjazd w góry ${loc}`,
      secondaryKeywords: ['checklista pakowania w góry', 'ubiór na górski szlak', mainKw],
      searchIntent: 'informational',
      format: 'checklista',
      titleIdea: `Co spakować na wyjazd w okolice ${loc} — praktyczna checklista na szlak i pobyt w obiekcie`,
      targetAngle: `Rzeczowa lista rzeczy do spakowania dopasowana do aktualnej pory roku i specyfiki obiektu (${client.clientType}) — od obuwia i odzieży na cebulkę po drobiazgi, których goście najczęściej zapominają.`,
      minWords: 850,
    },
    {
      id: `${client.clientId}-swieta-sylwester-planowanie`,
      pillar: 'sezon-zima',
      category: 'Zima w górach',
      primaryKeyword: `Boże Narodzenie i Sylwester ${loc} noclegi`,
      secondaryKeywords: [mainKw, 'święta w górach jak zaplanować', 'zimowy pobyt w górach'],
      searchIntent: 'commercial',
      format: 'przewodnik-sezonowy',
      titleIdea: `Boże Narodzenie i Sylwester w okolicy ${loc} — jak zaplanować spokojny zimowy pobyt`,
      targetAngle: `O czym pamiętać planując wyjazd świąteczno-sylwestrowy w ten region (godziny otwarcia sklepów i restauracji, dojazd zimą, rezerwacja z wyprzedzeniem, zimowe spacery w pobliżu ${client.clientName}).`,
      minWords: 850,
      seasonalMonths: [9, 10, 11],
    },
    {
      id: `${client.clientId}-kuchnia-regionalna-smaki`,
      pillar: 'lokalne',
      category: 'Kuchnia i tradycja',
      primaryKeyword: `kuchnia regionalna i lokalne produkty ${loc}`,
      secondaryKeywords: ['co zjeść w górach', 'tradycyjne potrawy regionu', secondKw],
      searchIntent: 'informational',
      format: 'przewodnik-lokalny',
      titleIdea: `Regionalne smaki w okolicy ${loc} — jakich potraw i lokalnych produktów warto spróbować`,
      targetAngle: `Autentyczne wprowadzenie w tradycyjną kuchnię regionu (np. sery, zupy, lokalne wypieki — ściśle dopasowane do regionu ${loc}), jak rozpoznać prawdziwe produkty regionalne i jak korzystać z wyposażonej kuchni/aneksu na miejscu. Zero zmyślonych nazw knajp.`,
      minWords: 850,
    },
    {
      id: `${client.clientId}-rezerwacja-bezposrednia-korzysci`,
      pillar: 'oferta',
      category: 'Praktyczne porady',
      primaryKeyword: `${client.clientName} rezerwacja bezpośrednia`,
      secondaryKeywords: [mainKw, secondKw, 'nocleg bez pośredników w górach'],
      searchIntent: 'commercial',
      format: 'faq-gosci',
      titleIdea: `Najczęstsze pytania gości przed przyjazdem do ${client.clientName} — wszystko, co warto wiedzieć`,
      targetAngle: `Praktyczne FAQ dla gości planujących pobyt w ${client.clientName} (${client.clientType}): jak wygląda zameldowanie, odległości do kluczowych atrakcji (${attractions}), elastyczność pobytu oraz dlaczego kontakt i rezerwacja bezpośrednio przez stronę obiektu dają najlepsze warunki.`,
      minWords: 850,
    },
    {
      id: `${client.clientId}-atrakcje-w-promieniu-15km`,
      pillar: 'lokalne',
      category: 'Przewodnik po okolicy',
      primaryKeyword: `atrakcje w okolicy ${loc}`,
      secondaryKeywords: [mainKw, 'co zobaczyć w pobliżu', ...client.attractionsList.slice(0, 2)],
      searchIntent: 'informational',
      format: 'przewodnik-lokalny',
      titleIdea: `Najciekawsze miejsca w pobliżu ${client.clientName} — subiektywny przewodnik po okolicy`,
      targetAngle: `Konkretny przewodnik po realnych punktach w okolicy (${attractions}) z podziałem na dystans (pieszo vs 10–20 min autem), praktycznymi wskazówkami i propozycją kolejności zwiedzania.`,
      minWords: 900,
    },
    {
      id: `${client.clientId}-wyjazd-dla-par-relaks`,
      pillar: 'dla-kogo',
      category: 'Przewodnik po okolicy',
      primaryKeyword: `weekend we dwoje ${loc}`,
      secondaryKeywords: [mainKw, 'spokojny nocleg w górach dla par', 'relaks w górach'],
      searchIntent: 'commercial',
      format: 'plan-pobytu',
      titleIdea: `Spokojny wyjazd we dwoje w okolice ${loc} — trasy spacerowe, termy i pomysł na 2 dni`,
      targetAngle: `Bez lukru i AI-banałów: konkretny plan na dwudniowy wypad dla pary — spokojny szlak widokowy, relaks w termach lub na miejscu w obiekcie (${client.clientType}), dobre godziny na wyjście i kolację.`,
      minWords: 850,
    },
  ];
}

export async function selectNextTopic(
  client: ClientConfig,
  existingArticles: ExistingArticle[],
  history: HistoryEntry[],
  date: Date
): Promise<TopicBrief> {
  let backlog: TopicBrief[] = [];

  if (client.topicsFile) {
    try {
      backlog = await loadBacklogFile(client.topicsFile);
    } catch (err: any) {
      console.error(`[Topics] Failed to load topicsFile ${client.topicsFile}: ${err?.message || err}`);
    }
  }

  if (backlog.length === 0) {
    if (isB2BClient(client)) {
      // Fallback to default brosystems backlog if topicsFile wasn't specified
      backlog = await loadBacklogFile('config/topics/brosystems.json');
    } else {
      backlog = buildB2CTopicBacklog(client);
    }
  }

  const currentMonth = date.getMonth(); // 0-11
  const recentPillars = new Set(
    history
      .slice(-2)
      .map((h) => h.pillar)
      .filter((p): p is string => Boolean(p))
  );

  // Score every topic: lower coverage = strongly preferred!
  const evaluated = backlog.map((topic, index) => {
    const coverage = computeTopicCoverageScore(topic, existingArticles, history);

    // Base score: 100 for uncovered, heavily penalized as coverage rises
    let score = 100 - coverage.score * 140;

    // Avoid repeating the exact same pillar back-to-back
    if (recentPillars.has(topic.pillar)) {
      score -= 18;
    }

    // Seasonal priority boost if topic fits current month
    if (topic.seasonalMonths && topic.seasonalMonths.length > 0) {
      if (topic.seasonalMonths.includes(currentMonth)) {
        score += 15;
      } else {
        score -= 10;
      }
    }

    // Small deterministic tie-breaker respecting backlog priority order
    score -= index * 0.25;

    return { topic, coverage, score };
  });

  evaluated.sort((a, b) => b.score - a.score);

  const best = evaluated[0];
  console.log(
    `[Topics] Selected "${best.topic.id}" (pillar=${best.topic.pillar}, coverage=${best.coverage.score.toFixed(
      2
    )}${best.coverage.matchedTitle ? `, closest="${best.coverage.matchedTitle}"` : ''}, score=${best.score.toFixed(1)})`
  );

  return best.topic;
}
