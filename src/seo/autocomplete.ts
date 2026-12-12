import axios from 'axios';

const AUTOCOMPLETE_URL = 'https://suggestqueries.google.com/complete/search';
const REQUEST_TIMEOUT_MS = 4_000;

/**
 * Fetch real Polish long-tail search suggestions from Google Autocomplete (free, no API key).
 * Always fails gracefully and returns an empty array on network error or throttling.
 */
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
        'User-Agent': 'Mozilla/5.0 (compatible; BroSystemsSeoBot/2.0)',
        'Accept': 'application/json',
      },
    });

    if (Array.isArray(response.data) && Array.isArray(response.data[1])) {
      return response.data[1]
        .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item: string) => item.trim());
    }
    return [];
  } catch (err: any) {
    console.warn(`[SEO Autocomplete] Skipping query "${cleaned}" (${err?.code || err?.message || 'error'})`);
    return [];
  }
}

/**
 * Expand a focus keyword into real Polish long-tail queries & user questions.
 * Runs at most 4 lightweight requests sequentially with short timeouts.
 */
export async function discoverLongTailKeywords(
  seedKeyword: string,
  locationHint?: string,
  isB2B: boolean = false
): Promise<string[]> {
  const queries: string[] = [seedKeyword];

  if (isB2B) {
    queries.push(`jak ${seedKeyword}`);
    queries.push(`${seedKeyword} cena`);
    queries.push(`${seedKeyword} opinie`);
  } else {
    const cleanLoc = (locationHint || '')
      .split(/[,/(]/)[0]
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join(' ');
    if (cleanLoc && !seedKeyword.toLowerCase().includes(cleanLoc.toLowerCase())) {
      queries.push(`${seedKeyword} ${cleanLoc}`);
    }
    queries.push(`co robić ${cleanLoc || seedKeyword}`);
    queries.push(`kiedy jechać ${cleanLoc || seedKeyword}`);
  }

  const seen = new Set<string>();
  const suggestions: string[] = [];

  for (const q of queries.slice(0, 4)) {
    const results = await fetchGoogleAutocomplete(q);
    for (const item of results) {
      const key = item.toLowerCase();
      if (!seen.has(key) && key !== seedKeyword.toLowerCase()) {
        seen.add(key);
        suggestions.push(item);
      }
    }
  }

  return suggestions.slice(0, 15);
}
