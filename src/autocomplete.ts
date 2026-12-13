import axios from 'axios';

const AUTOCOMPLETE_URL = 'https://suggestqueries.google.com/complete/search';
const REQUEST_TIMEOUT_MS = 4_000;

export interface OpeningHookSpec {
  id: string;
  name: string;
  instruction: string;
}

export const OPENING_HOOKS: OpeningHookSpec[] = [
  {
    id: 'direct_number',
    name: 'Konkretna liczba lub koszt na start',
    instruction:
      'Zacznij pierwszy akapit od konkretnej liczby, kwoty, progu lub czasu z Fact Sheetu. Zero wstępów o porze roku czy pogodzie.',
  },
  {
    id: 'reader_question',
    name: 'Pytanie z wyszukiwarki + szybka odpowiedź',
    instruction:
      'Zacznij od jednego konkretnego pytania, jakie użytkownik wpisuje w Google, i już w 2. zdaniu podaj bezpośrednią odpowiedź.',
  },
  {
    id: 'myth_bust',
    name: 'Obalenie częstego mitu',
    instruction:
      'Zacznij od wskazania częstego błędnego założenia w tej tematyce i od razu zestaw je ze stanem faktycznym.',
  },
  {
    id: 'operational_scene',
    name: 'Realna sytuacja decyzyjna (bez fikcyjnych imion)',
    instruction:
      'Zacznij od krótkiej, konkretnej sytuacji decyzyjnej czytelnika — bez zmyślonych imion właścicieli ani fikcyjnych historii.',
  },
  {
    id: 'contrast',
    name: 'Kontrast dwóch podejść',
    instruction:
      'Zacznij od porównania dwóch skrajnych sposobów rozwiązania tego problemu i wskaż różnicę w efekcie.',
  },
  {
    id: 'quick_verdict',
    name: 'Krótki werdykt TL;DR na górze',
    instruction:
      'Zacznij od zwięzłej, 2-zdaniowej odpowiedzi na główne pytanie z tytułu (pod Featured Snippets / AI Overviews), a potem przejdź do szczegółów.',
  },
];

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/**
 * Deterministic opening hook rotation per client/topic/existingCount so consecutive articles
 * never open with identical repetitive intros.
 */
export function selectOpeningHook(
  clientId: string,
  topicId: string,
  existingArticleCount: number
): OpeningHookSpec {
  const index = (hashString(`${clientId}:${topicId}`) + existingArticleCount) % OPENING_HOOKS.length;
  return OPENING_HOOKS[index];
}

export async function fetchGoogleAutocomplete(query: string): Promise<string[]> {
  const cleaned = query.trim();
  if (!cleaned) return [];

  try {
    const response = await axios.get(AUTOCOMPLETE_URL, {
      params: {
        client: 'firefox',
        hl: 'pl',
        gl: 'pl',
        q: cleaned,
      },
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; BroSystemsSeoEngine/2.1)',
        Accept: 'application/json',
      },
    });

    if (Array.isArray(response.data) && Array.isArray(response.data[1])) {
      return response.data[1]
        .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item: string) => item.trim());
    }
    return [];
  } catch (err: any) {
    console.warn(
      `[SEO Autocomplete] Skipping "${cleaned}" (${err?.code || err?.message || 'request failed'})`
    );
    return [];
  }
}

/**
 * Discovers real Polish long-tail queries & questions from Google Autocomplete (free, no API key).
 * Always fails gracefully and returns [] on timeout or throttling.
 */
export async function discoverLongTailQueries(
  primaryKeyword: string,
  locationHint: string,
  isB2B: boolean
): Promise<string[]> {
  if (process.env.DISABLE_GOOGLE_AUTOCOMPLETE === 'true') {
    return [];
  }

  const queries: string[] = [primaryKeyword];
  if (isB2B) {
    queries.push(`jak ${primaryKeyword}`);
    queries.push(`${primaryKeyword} cena`);
  } else {
    const shortLoc = locationHint.split(/[,/(]/)[0].trim().split(/\s+/).slice(0, 2).join(' ');
    if (shortLoc && !primaryKeyword.toLowerCase().includes(shortLoc.toLowerCase())) {
      queries.push(`${primaryKeyword} ${shortLoc}`);
    }
    queries.push(`co zobaczyć ${shortLoc || primaryKeyword}`);
  }

  const seen = new Set<string>([primaryKeyword.toLowerCase()]);
  const collected: string[] = [];

  for (const q of queries.slice(0, 3)) {
    const suggestions = await fetchGoogleAutocomplete(q);
    for (const s of suggestions) {
      const key = s.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        collected.push(s);
      }
    }
  }

  return collected.slice(0, 10);
}

export function formatAutocompleteBlock(queries: string[]): string {
  if (!queries || queries.length === 0) {
    return '- (brak dodatkowych zapytań z Google Autocomplete — oprzyj się na głównym i pobocznych słowach kluczowych)';
  }
  return queries.map((q) => `- ${q}`).join('\n');
}
