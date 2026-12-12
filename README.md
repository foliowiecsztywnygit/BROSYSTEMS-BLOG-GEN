# BROSYSTEMS AI SEO Content Engine v2.0

Scentralizowany mikroserwis Node.js (TypeScript) do automatycznego planowania tematów pod SEO, generowania i publikowania artykułów na blogi klientów oraz bloga B2B BROSYSTEMS.

## Co nowego w v2.0

- **Dwuetapowy silnik SEO (Strateg → Pisarz → Quality Gate):**
  1. **Synchronizacja z GitHubem (`data/repo-cache.json`)** — przed generacją pobiera realną listę opublikowanych wpisów `.md` z repozytorium klienta (z cache po SHA), dzięki czemu historia nigdy się nie rozjeżdża.
  2. **Taksonomia SEO + polski stemmer** — 8 filarów (34 klastry) dla B2B i 8 dynamicznych filarów dla B2C, z rotacją formatów, stylów otwarcia (Opening Hook) i słów kluczowych klienta z `config/clients.json`.
  3. **Darmowy Google Autocomplete (PL)** — pobiera realne polskie zapytania długiego ogona z 4-sekundowym timeoutem i bezpiecznym fallbackiem.
  4. **Etap 1 — SEO Strateg (`gpt-4.1-mini`)** — tworzy strukturalny brief (tytuł bez kanibalizacji, primary/secondary keywords, plan H2, 1–3 prawdziwe linki wewnętrzne do istniejących artykułów).
  5. **Etap 2 — Pisarz (`gpt-4.1`)** — pisze artykuł bez AI slopu, bez zmyślonych case studies i bez fikcyjnych wywiadów (wyłącznie uczciwe, modelowe kalkulacje i twarde dane).
  6. **Etap 3 — Quality Gate** — ocenia artykuł (0–100), sprawdza długość, strukturę H2, brak slopu/HTML/placeholderów, podobieństwo tytułu do istniejących wpisów i poprawność `relatedSlugs`; w razie błędów zleca jedną ukierunkowaną poprawkę.
- **Niezawodna publikacja i kolejka:**
  - `SerializedJobQueue` z gwarancją `try/finally`, twardym timeoutem zadania (6 min), deduplikacją i odstępem 5 min między buildami Coolify.
  - Jawne timeouty HTTP (OpenAI 120s, GitHub 25s, Coolify webhook 30s).
  - Automatyczne rozwiązywanie kolizji slugów (koniec z błędami GitHub `HTTP 422`).
  - Frontmatter zgodny z B2B i B2C (zawsze zapisuje zarówno `date` ISO i `updatedAt`, jak i `description` i `excerpt`).
  - Brak szturmu po restarcie kontenera (auto-run przy starcie domyślnie wyłączony — włączany tylko przez `RUN_ON_STARTUP=true`).

## Zmienne środowiskowe (Coolify)

- `OPENAI_API_KEY` — klucz API OpenAI (wymagany).
- `GITHUB_TOKEN` — Personal Access Token z uprawnieniami zapisu do repozytoriów klientów (wymagany).
- `COOLIFY_API_TOKEN` — token Bearer do wywoływania webhooków redeploy w Coolify (zalecany).
- `RUN_ON_STARTUP` — opcjonalnie `true`, aby po starcie kontenera dodać wszystkich klientów do kolejki (domyślnie `false`).
- `ADMIN_TOKEN` — opcjonalny token Bearer zabezpieczający ręczny endpoint `POST /trigger/:clientId`.
- `PORT` — port serwera HTTP (domyślnie `3000`).

## Endpointy diagnostyczne

- `GET /health` (lub `GET /`) — `200 OK` dla health checku Coolify.
- `GET /status` — JSON z czasem działania, stanem kolejki, ostatnim błędem/sukcesem, ostatnim slugiem, wynikiem Quality Gate i statusem webhooka dla każdego klienta.
- `POST /trigger/:clientId` — ręczne dodanie wybranego klienta do kolejki (z nagłówkiem `Authorization: Bearer $ADMIN_TOKEN`, jeśli ustawiono `ADMIN_TOKEN`).

## Harmonogram (bez kolizji)

- **B2B (`brosystems`)**: poniedziałek, środa, piątek o `09:00 UTC` (`0 9 * * 1,3,5`).
- **B2C (8 obiektów)**: 1× w tygodniu, rozłożone na osobne dni i godziny (pon–pt, 09:00–11:00 UTC).

## Uruchomienie i testy lokalne

```bash
npm install
npm test                  # kompilacja TS + testy jednostkowe i symulacje anty-duplikacji
npm run dry-run -- brosystems   # podgląd generacji bez pusha na GitHuba
npm run build && npm start
```
