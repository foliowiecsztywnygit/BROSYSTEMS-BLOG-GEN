# BROSYSTEMS SEO Content Engine v2

Scentralizowany mikroserwis Node.js (TypeScript) do generowania i publikowania wartościowych, zweryfikowanych artykułów SEO dla bloga B2B (`brosystems.pl`) oraz blogów klientów noclegowych (B2C).

## Najważniejsze funkcje (v2)

- **Backlog SEO (1 intencja = 1 URL):** B2B korzysta z zaplanowanej kolejki 30 tematów w `config/topics/brosystems.json` (zero fake case studies, zero fake wywiadów, zero powielania Google Moja Firma). B2C korzysta z matrycy realnych intencji turystycznych opartych o `keywords` i `verifiedFacts`.
- **Single Source of Truth = GitHub:** przed każdym generowaniem silnik synchronizuje istniejące wpisy z repozytorium klienta (z lokalnym cache po `sha` w `data/repo-cache.json`), aby zapobiegać kanibalizacji i budować **prawdziwe linkowanie wewnętrzne** (`relatedSlugs` + linki kontekstowe).
- **Weryfikacja faktów przez OpenAI Responses API (`web_search`):** 2-etapowy pipeline najpierw zbiera aktualne fakty (Polska, `Europe/Warsaw`), a dopiero potem generuje artykuł przy `temperature: 0.5`.
- **Twardy Quality Gate:** blokuje publikację duplikatów (kanibalizacja), zmyślonych case studies/wywiadów, AI-klisz, keyword stuffingu, nieistniejących linków wewnętrznych i za krótkich tekstów (z 1 automatyczną próbą naprawy).
- **Tryb Pull Request dla B2B (`publishMode: "pr"`):** dla `brosystems` otwiera Pull Request z raportem QA i źródłami do akceptacji przed wdrożeniem; dla B2C publikuje bezpośrednio (`publishMode: "direct"`).
- **Niezawodność kolejki i alerty e-mail (SMTP):**
  - Twarde timeouty na wszystkie wywołania (OpenAI, GitHub, Coolify webhook) i na cały job (`5 min`), `try...finally` w kolejce oraz watchdog (`>15 min` -> `/health` zwraca HTTP `500`, żeby Coolify sam zrestartował kontener).
  - Powiadomienia e-mail (SMTP / `nodemailer`) przy błędach krytycznych (quota OpenAI, błąd GitHuba, odrzucenie przez Quality Gate, zawieszona kolejka) oraz link do każdego nowego PR B2B.
  - Wyłączone automatyczne generowanie przy restarcie kontenera (`RUN_ON_STARTUP=false` domyślnie).

## Struktura katalogów

- `config/clients.json` — lista klientów, rozłożone harmonogramy cron, `publishMode`, `verifiedFacts`.
- `config/topics/brosystems.json` — backlog tematów SEO B2B (1 intencja = 1 URL).
- `data/history.json` — historia opublikowanych artykułów z metadanymi (`topicId`, `slug`, `pillar`, `url`).
- `data/repo-cache.json` — cache metadanych wpisów z GitHuba kluczowany po `sha`.

## Wdrożenie w Coolify (Docker)

### 1. Zmienne środowiskowe

Pełna lista w `.env.example`. Najważniejsze:
- `OPENAI_API_KEY` — klucz API OpenAI (z dostępem do `gpt-4.1` i Responses API `web_search`).
- `GITHUB_TOKEN` — token GitHuba z uprawnieniami `contents: write` oraz **`pull_requests: write`** (wymagane dla trybu PR w `brosystems`).
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `ALERT_EMAIL_TO` — konfiguracja alertów e-mail i powiadomień o nowych PR.
- `TRIGGER_SECRET` — opcjonalny sekret dla ręcznego wywołania pojedynczego klienta przez `POST /trigger/:clientId`.

### 2. Persistent Storage w Coolify

- `/app/data` — persystencja `history.json` oraz `repo-cache.json`.
- `/app/config` — tylko jeśli chcesz edytować `clients.json` poza repozytorium (uwaga: zmapowanie pustego wolumenu na `/app/config` nadpisze pliki z obrazu Docker, w tym `config/topics/brosystems.json`!).

### 3. Endpointy diagnostyczne i sterujące

- `GET /health` — zwraca JSON ze stanem kolejki, czasem działania oraz ostatnim sukcesem/błędem każdego klienta (zwraca `500`, jeśli kolejka utknie > 15 min).
- `POST /trigger/:clientId` — ręczne dodanie konkretnego klienta do kolejki (wymaga nagłówka `Authorization: Bearer <TRIGGER_SECRET>`).

## Uruchomienie lokalne i testy

```bash
npm install
npm run build
npm test
npm run dev
```
