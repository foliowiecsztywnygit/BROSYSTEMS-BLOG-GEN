import {
  ArticleFormatSpec,
  ClientConfig,
  HistoryEntry,
  OpeningHookSpec,
  PublishedPostSummary,
  TopicCluster,
  TopicSelection,
} from '../types';

// ─────────────────────────────────────────────────────────────
// POLISH TEXT NORMALIZATION & STEM-AWARE SIMILARITY
// Fixes Polish declension bugs (e.g. "współpraca" vs "współpracy")
// ─────────────────────────────────────────────────────────────

const POLISH_STOPWORDS = new Set([
  'dla', 'jak', 'czy', 'oraz', 'przy', 'przez', 'ktore', 'ktory', 'ktora',
  'ktorych', 'ktorym', 'ktorej', 'tego', 'tych', 'twoj', 'twoja', 'twoje',
  'twoich', 'twoim', 'swoim', 'swoja', 'swoje', 'swoich', 'jest', 'beda',
  'bedzie', 'moze', 'mozna', 'warto', 'roku', '2025', '2026', '2027',
  'praktyczny', 'poradnik', 'kompletny', 'przewodnik', 'najlepsze', 'wszystko',
  'musisz', 'wiedziec', 'krok', 'kroku', 'realne', 'konkretne', 'liczby',
  'gory', 'gorach', 'podhale', 'podhalu', 'obiekt', 'obiektu', 'obiektow',
  'noclegi', 'noclegow', 'nocleg', 'noclegach', 'pensjonat', 'pensjonatu', 'pensjonatow',
  // Format-filler words that mask duplicate topics across Checklist / FAQ / Guide / Mistakes
  'checklist', 'checklista', 'punktow', 'punkty', 'pytan', 'pytania',
  'zadaje', 'kazdy', 'wlasciciel', 'wlasciciela', 'wlascicieli', 'bledow',
  'bledy', 'sposobow', 'rzeczy', 'najczestszych', 'najwieksze', 'praktyce',
  'naprawde', 'oplaca', 'zrobic', 'wybrac', 'dziala', 'daje', 'wiecej',
  'sprawdz', 'zobacz', 'porownanie', 'analiza', 'raport', 'plan', 'dzialania',
]);

export function normalizePolish(text: string): string {
  return text
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lightweight stemmer for Polish inflectional endings (strips common suffixes / truncates long stems).
 * Keeps short roots intact while matching declensions like:
 * - "wspolpraca" / "wspolpracy" / "wspolprace" -> "wspolpr"
 * - "sokolica" / "sokolicy" / "sokolice" -> "sokolic"
 * - "wizytowka" / "wizytowke" / "wizytowki" -> "wizytow"
 */
export function stemPolishWord(word: string): string {
  const clean = normalizePolish(word).replace(/-/g, '');
  if (clean.length <= 4) return clean;
  // Strip common Polish inflection suffixes
  const stripped = clean.replace(
    /(owymi|owych|owego|owej|nego|nymi|nych|owej|ami|ach|owi|emu|iego|ych|ego|nej|nym|cja|cji|cje|niu|nia|nie|owy|owa|owe|ski|ska|skie|ka|ki|ke|ko|cy|ca|ce|ow|em|ie|om|am|iu|ia|y|i|a|e|u|o)$/,
    ''
  );
  const root = stripped.length >= 4 ? stripped : clean;
  return root.slice(0, 7);
}

export function extractStems(text: string): Set<string> {
  const normalized = normalizePolish(text).replace(/-/g, ' ');
  const tokens = normalized.split(/\s+/).filter(w => w.length >= 3 && !POLISH_STOPWORDS.has(w));
  const stems = new Set<string>();
  for (const token of tokens) {
    const stem = stemPolishWord(token);
    if (stem.length >= 3) {
      stems.add(stem);
    }
  }
  return stems;
}

export function computeStemSimilarity(a: string, b: string): number {
  const stemsA = extractStems(a);
  const stemsB = extractStems(b);
  if (stemsA.size === 0 || stemsB.size === 0) return 0;

  let intersection = 0;
  for (const s of stemsA) {
    if (stemsB.has(s)) intersection++;
  }
  if (intersection === 0) return 0;

  // Sørensen–Dice coefficient balances precision & recall across short/long Polish titles
  return (2 * intersection) / (stemsA.size + stemsB.size);
}

export function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

// ─────────────────────────────────────────────────────────────
// OPENING HOOKS — breaks repetitive "Listopad na Podhalu..." slop
// ─────────────────────────────────────────────────────────────

export const OPENING_HOOKS: OpeningHookSpec[] = [
  {
    id: 'direct_number',
    name: 'Konkretna liczba lub koszt na start',
    instruction: 'Zacznij pierwszy akapit od twardej liczby, dystansu, kwoty w PLN lub realnego czasu (np. konkretnego kosztu prowizji, czasu przejścia albo straty z jednego błędu). Zero wstępu o pogodzie czy porze roku.',
  },
  {
    id: 'reader_question',
    name: 'Konkretne pytanie z praktyki',
    instruction: 'Zacznij od jednego ostrego, konkretnego pytania, jakie faktycznie zadaje czytelnik szukający rozwiązania w Google, i od razu w 2. zdaniu daj wstępną odpowiedź.',
  },
  {
    id: 'myth_bust',
    name: 'Obalenie popularnego mitu',
    instruction: 'Zacznij od wskazania częstego, kosztownego błędnego przekonania w branży lub w danym regionie i od razu pokaż, jak to wygląda w praktyce.',
  },
  {
    id: 'operational_scene',
    name: 'Realna sytuacja bez zmyślonych imion',
    instruction: 'Zacznij od krótkiej, wiarygodnej sytuacji z życia (bez zmyślonych imion typu „Marek z Białki”!) — konkretny moment decyzyjny, w którym znajduje się czytelnik.',
  },
  {
    id: 'contrast',
    name: 'Zestawienie dwóch skrajnych podejść',
    instruction: 'Zacznij od wyraźnego kontrastu: dwa obiekty / dwa podejścia do tej samej sytuacji i konkretna różnica w efekcie.',
  },
  {
    id: 'quick_verdict',
    name: 'Szybka odpowiedź (TL;DR) na górze',
    instruction: 'Zacznij od zwięzłej, konkretnej odpowiedzi na główne pytanie z tytułu (jak do Google Featured Snippet), a w kolejnym zdaniu zapowiedz, co dokładnie rozłożysz na czynniki pierwsze.',
  },
];

// ─────────────────────────────────────────────────────────────
// ARTICLE FORMATS — ZERO fake case studies, ZERO fake interviews
// ─────────────────────────────────────────────────────────────

export const B2B_FORMATS: ArticleFormatSpec[] = [
  {
    id: 'guide',
    name: 'Poradnik wdrożeniowy krok po kroku',
    instruction: 'Ustrukturyzuj tekst jako 5–7 konkretnych kroków wdrożenia (każdy krok jako H2). Przy każdym kroku podaj: co dokładnie zrobić, ile czasu to zajmuje, ile kosztuje i jaki błąd najczęściej psuje efekt.',
    titleGuidance: 'Konkretny tytuł poradnikowy (np. "Jak wdrożyć...", "Przewodnik po...", "... krok po kroku").',
  },
  {
    id: 'comparison',
    name: 'Uczciwe porównanie A vs B z tabelą',
    instruction: 'Porównaj dwa realne rozwiązania lub modele biznesowe. Umieść czytelną tabelę Markdown (6–8 kryteriów: koszt, prowizja, czas obsługi, ryzyko, dla kogo). Rozwiń najważniejsze różnice i zakończ jasnym werdyktem „kiedy wybrać A, a kiedy B”.',
    titleGuidance: 'Tytuł porównawczy ("[A] vs [B] — co wybrać...", "[A] czy [B]? Uczciwe porównanie kosztów i efektów").',
  },
  {
    id: 'checklist',
    name: 'Checklista audytowa',
    instruction: 'Stwórz praktyczną listę kontrolną 8–10 punktów pogrupowanych tematycznie w 4–6 sekcjach H2. Każdy punkt musi zawierać kryterium „jak sprawdzić w 2 minuty” oraz konsekwencję finansową lub operacyjną pominięcia tego punktu.',
    titleGuidance: 'Tytuł audytowy ("Checklista: ...", "Audyt ... — X punktów do sprawdzenia przed...").',
  },
  {
    id: 'calculator',
    name: 'Modelowa kalkulacja finansowa (3 skale obiektu)',
    instruction: 'Zbuduj artykuł wokół transparentnej, oznaczonej jako MODELOWA kalkulacji dla 3 typowych wielkości obiektów (np. 3 domki / pensjonat 10 pokoi / obiekt 20 pokoi). Użyj tabeli Markdown z przychodem, prowizjami, kosztami stałymi i zyskiem netto. NIGDY nie wymyślaj fikcyjnych osób ani fałszywych historii klientów.',
    titleGuidance: 'Tytuł analityczno-liczbowy ("Kalkulacja: ...", "Policz marżę: ...", "Matematyka [temat] dla małych i średnich obiektów"). Zakaz zaczynania od "Ile kosztują Cię..." / "Ile tracisz...".',
  },
  {
    id: 'mistakes',
    name: 'Najczęstsze błędy i instrukcja naprawy',
    instruction: 'Omów 6–7 konkretnych, mierzalnych błędów operacyjnych lub marketingowych. Dla każdego błędu (osobne H2 lub zgrupowane H2/H3) podaj: objaw, koszt/stratę oraz dokładny sposób naprawy.',
    titleGuidance: 'Tytuł problem-solution ("X błędów w ..., które obniżają rezerwacje", "Dlaczego [element] nie sprzedaje i jak to naprawić").',
  },
  {
    id: 'faq',
    name: 'Konkretne FAQ właścicieli obiektów',
    instruction: 'Odpowiedz na 7–9 realnych pytań, jakie właściciele wpisują w Google (każde pytanie jako H2). Pierwsze zdanie pod każdym H2 musi dawać bezpośrednią odpowiedź (pod Google AI Overviews / Featured Snippets), a kolejne 2 akapity liczby i szczegóły wdrożenia.',
    titleGuidance: 'Tytuł pytaniowy lub przeglądowy ("[Temat] w obiekcie noclegowym — konkretne odpowiedzi na X pytań").',
  },
  {
    id: 'playbook',
    name: 'Plan działania z harmonogramem',
    instruction: 'Przygotuj konkretny plan wdrożenia rozpisany na etapy (np. Tydzień 1, Tydzień 2, Tydzień 3–4 lub 30 dni). Zawrzyj tabelę priorytetów (działanie, czas, koszt, wpływ na rezerwacje bezpośrednie).',
    titleGuidance: 'Tytuł wdrożeniowy ("Plan na 30 dni: ...", "Harmonogram działań: jak przygotować [obszar]...").',
  },
  {
    id: 'audit',
    name: 'Głęboki audyt techniczno-biznesowy',
    instruction: 'Przeanalizuj jeden konkretny element biznesu noclegowego (np. stronę główną, cennik, kartę pokoju, lejek rezerwacji, politykę zaliczek) punkt po punkcie — wskaż standard rynkowy, czerwone flagi i wzorcowy schemat.',
    titleGuidance: 'Tytuł ekspercki ("Audyt [element]: co decyduje o rezerwacji bezpośredniej", "Anatomia skutecznego [element] dla pensjonatu i domków").',
  },
];

export const B2C_FORMATS: ArticleFormatSpec[] = [
  {
    id: 'local_itinerary',
    name: 'Gotowy plan dnia lub weekendu',
    instruction: 'Rozpisz konkretny plan wyjścia (np. poranek, południe, popołudnie, wieczór — z orientacyjnymi godzinami, czasami dojścia/dojazdu, parkingiem i przerwą na jedzenie). Dodaj tabelę podsumowującą trasę (czas, trudność, koszt, dla kogo).',
    titleGuidance: 'Konkretny tytuł z planem (np. "Weekend w [miejsce] — gotowy plan na 2 dni bez pośpiechu", "Jeden dzień na [atrakcja]: plan od rana do wieczora").',
  },
  {
    id: 'guide',
    name: 'Praktyczny przewodnik po jednym konkretnym miejscu lub trasie',
    instruction: 'Skup się GŁĘBOKO na jednym konkretnym temacie/atrakcji/szlaku zamiast pisać ogólnikowo o całym regionie. Podaj dojazd, parkowanie, godziny startu, czas przejścia, warianty na pogodę i praktyczne wskazówki gospodarza.',
    titleGuidance: 'Konkretny tytuł pod frazę SEO (np. "[Atrakcja] z [miejscowość]: dojazd, czas przejścia i praktyczne wskazówki").',
  },
  {
    id: 'comparison',
    name: 'Porównanie opcji w okolicy z tabelą',
    instruction: 'Porównaj 3–4 konkretne trasy, atrakcje lub warianty spędzania czasu w okolicy obiektu. Dodaj tabelę porównawczą (czas, odległość od obiektu, poziom trudności, czy dla dzieci, kiedy najlepiej jechać).',
    titleGuidance: 'Tytuł porównawczy ("Który szlak/atrakcję wybrać w [miejsce]? Porównanie dla rodzin i par").',
  },
  {
    id: 'checklist',
    name: 'Checklista logistyczna przed wyjazdem',
    instruction: 'Przygotuj konkretną listę rzeczy do ogarnięcia przed przyjazdem lub wyjściem w teren (ubiór pod aktualne warunki, bilety online, godziny otwarcia, parkowanie, płatności). Zero banalnych oczywistości.',
    titleGuidance: 'Tytuł praktyczny ("Co zabrać i jak zaplanować wyjazd do [miejsce] — lista od gospodarzy").',
  },
  {
    id: 'mistakes',
    name: 'Jak ominąć tłumy, korki i turystyczne pułapki',
    instruction: 'Pokaż 5–6 konkretnych pułapek lub błędów turystów w tej okolicy (np. złe godziny wyjazdu, drogie parkingi, przereklamowane punkty) i przy każdym podaj sprawdzoną, lokalną alternatywę.',
    titleGuidance: 'Tytuł anty-pułapkowy ("Jak zwiedzać [miejsce] bez stania w korkach — 6 wskazówek z pierwszej ręki").',
  },
  {
    id: 'faq',
    name: 'Najczęstsze pytania gości (FAQ gospodarzy)',
    instruction: 'Zebrań 6–8 realnych pytań, które goście zadają przed rezerwacją lub przy zameldowaniu (dojazd zimą/latem, sklepy, restauracje, zasięg, trasy dla dzieci, bilety). Każde pytanie jako H2 z konkretną odpowiedzią od pierwszego zdania.',
    titleGuidance: 'Tytuł pytaniowy ("Wyjazd do [miejsce] — odpowiedzi na pytania, które najczęściej zadają nam goście").',
  },
];

// ─────────────────────────────────────────────────────────────
// B2B SEO PILLAR & CLUSTER MATRIX (8 Pillars × 4–5 Clusters = 34 Clusters)
// ─────────────────────────────────────────────────────────────

export const B2B_TOPIC_CLUSTERS: TopicCluster[] = [
  // PILLAR 1: DIRECT BOOKINGS (Rezerwacje bezpośrednie)
  {
    id: 'b2b-direct-booking-engine-ux',
    pillarId: 'direct-bookings',
    pillarName: 'Rezerwacje bezpośrednie',
    category: 'Technologia',
    topicPrompt: 'Jak zaprojektować proces rezerwacji bezpośredniej na stronie obiektu, żeby gość kończył rezerwację w 3 krokach bez dzwonienia',
    seedKeywords: ['silnik rezerwacji na stronę', 'rezerwacje bezpośrednie bez prowizji', 'system rezerwacji online pensjonat'],
    intent: 'commercial',
    recommendedFormats: ['guide', 'audit', 'checklist'],
  },
  {
    id: 'b2b-direct-deposits-cancellation',
    pillarId: 'direct-bookings',
    pillarName: 'Rezerwacje bezpośrednie',
    category: 'Zarabianie na wynajmie',
    topicPrompt: 'Zadatek czy zaliczka, bezzwrotna czy elastyczna anulacja — jak ułożyć politykę przedpłat na własnej stronie, żeby ograniczyć anulacje bez odstraszania gości',
    seedKeywords: ['zadatek a zaliczka noclegi', 'polityka anulacji rezerwacji pensjonat', 'płatności online noclegi'],
    intent: 'informational',
    recommendedFormats: ['comparison', 'faq', 'guide'],
  },
  {
    id: 'b2b-direct-price-advantage',
    pillarId: 'direct-bookings',
    pillarName: 'Rezerwacje bezpośrednie',
    category: 'Zarabianie na wynajmie',
    topicPrompt: 'Jak legalnie i skutecznie komunikować korzyści z rezerwacji bezpośredniej (cena, elastyczny check-in, pakiety) bez łamania zasad portali',
    seedKeywords: ['rezerwacja bezpośrednia korzyści', 'jak przekonać gościa do rezerwacji ze strony', 'taniej bezpośrednio niż na booking'],
    intent: 'commercial',
    recommendedFormats: ['playbook', 'mistakes', 'guide'],
  },
  {
    id: 'b2b-direct-payments-stripe-blik',
    pillarId: 'direct-bookings',
    pillarName: 'Rezerwacje bezpośrednie',
    category: 'Technologia',
    topicPrompt: 'Płatności online (BLIK, karty, Apple Pay) vs tradycyjny przelew za zadatek — wpływ na domykane rezerwacje i czas obsługi',
    seedKeywords: ['płatności online na stronie pensjonatu', 'blik rezerwacja noclegu', 'przelew za zadatek czy płatność online'],
    intent: 'comparison',
    recommendedFormats: ['comparison', 'calculator', 'faq'],
  },

  // PILLAR 2: OTA ECONOMICS (Ekonomia portali i prowizje)
  {
    id: 'b2b-ota-real-cost-math',
    pillarId: 'ota-economics',
    pillarName: 'Ekonomia portali rezerwacyjnych',
    category: 'Zarabianie na wynajmie',
    topicPrompt: 'Pełny rachunek prowizji portali rezerwacyjnych: prowizja bazowa, programy rabatowe (Genius), koszty płatności i wpływ na marżę netto obiektu',
    seedKeywords: ['prowizja booking com ile wynosi', 'koszty sprzedaży przez portale noclegowe', 'jak zmniejszyć prowizje booking'],
    intent: 'informational',
    recommendedFormats: ['calculator', 'audit', 'mistakes'],
  },
  {
    id: 'b2b-ota-billboard-effect',
    pillarId: 'ota-economics',
    pillarName: 'Ekonomia portali rezerwacyjnych',
    category: 'Marketing obiektów',
    topicPrompt: 'Efekt billboardu: jak wykorzystywać portale rezerwacyjne do pozyskiwania pierwszego kontaktu i zamieniać sprawdzających gości w rezerwacje na własnej stronie',
    seedKeywords: ['efekt billboardu hotelarstwo', 'jak uniezależnić się od booking', 'własna strona a booking'],
    intent: 'commercial',
    recommendedFormats: ['playbook', 'guide', 'audit'],
  },
  {
    id: 'b2b-ota-airbnb-vs-booking-vs-direct',
    pillarId: 'ota-economics',
    pillarName: 'Ekonomia portali rezerwacyjnych',
    category: 'Sezon i strategia',
    topicPrompt: 'Booking.com, Airbnb, polskie portale ogłoszeniowe i własna strona — jak podzielić kanały sprzedaży dla domków, willi i pensjonatu',
    seedKeywords: ['booking czy airbnb dla domków', 'gdzie ogłaszać noclegi w polsce', 'kanały sprzedaży obiektu noclegowego'],
    intent: 'comparison',
    recommendedFormats: ['comparison', 'calculator', 'playbook'],
  },
  {
    id: 'b2b-ota-overdependence-risks',
    pillarId: 'ota-economics',
    pillarName: 'Ekonomia portali rezerwacyjnych',
    category: 'Porady biznesowe',
    topicPrompt: 'Co się dzieje, gdy 90% rezerwacji pochodzi z jednego portalu: zmiany algorytmu, blokada konta i plan dywersyfikacji na 90 dni',
    seedKeywords: ['uzależnienie od booking com', 'dywersyfikacja rezerwacji pensjonat', 'plan przejścia na rezerwacje bezpośrednie'],
    intent: 'informational',
    recommendedFormats: ['playbook', 'mistakes', 'checklist'],
  },

  // PILLAR 3: LOCAL SEO & CONTENT (SEO i widoczność w Google)
  {
    id: 'b2b-seo-website-structure',
    pillarId: 'local-seo',
    pillarName: 'SEO lokalne obiektów noclegowych',
    category: 'Marketing obiektów',
    topicPrompt: 'Architektura strony pensjonatu lub domków pod Google: jakie podstrony (pokoje, okolica, cennik, FAQ, blog) naprawdę ściągają rezerwacje z wyszukiwarki',
    seedKeywords: ['seo dla hotelu i pensjonatu', 'pozycjonowanie strony z noclegami', 'struktura strony obiektu noclegowego'],
    intent: 'informational',
    recommendedFormats: ['guide', 'audit', 'checklist'],
  },
  {
    id: 'b2b-seo-longtail-keywords',
    pillarId: 'local-seo',
    pillarName: 'SEO lokalne obiektów noclegowych',
    category: 'Marketing obiektów',
    topicPrompt: 'Frazy długiego ogona dla noclegów w górach (np. domek z balią, nocleg blisko szlaku, pokoje z widokiem) — jak wyprzedzić duże portale bez budżetu reklamowego',
    seedKeywords: ['pozycjonowanie lokalne noclegi', 'frazy kluczowe dla pensjonatu', 'jak zdobyć ruch z google na stronę domków'],
    intent: 'informational',
    recommendedFormats: ['guide', 'playbook', 'comparison'],
  },
  {
    id: 'b2b-seo-gbp-local-pack',
    pillarId: 'local-seo',
    pillarName: 'SEO lokalne obiektów noclegowych',
    category: 'Marketing obiektów',
    topicPrompt: 'Wizytówka w Mapach Google (Profil Firmy) dla obiektów noclegowych: kategorie, atrybuty, link do własnej rezerwacji i najczęstsze błędy w konfiguracji',
    seedKeywords: ['profil firmy w google noclegi', 'wizytówka google maps pensjonat', 'link do rezerwacji w mapach google'],
    intent: 'informational',
    recommendedFormats: ['checklist', 'mistakes', 'audit'],
  },
  {
    id: 'b2b-seo-ai-search-overviews',
    pillarId: 'local-seo',
    pillarName: 'SEO lokalne obiektów noclegowych',
    category: 'Technologia',
    topicPrompt: 'Jak turyści szukają noclegów w Google AI i ChatGPT — co musi być na stronie obiektu (dane strukturalne, konkretne odległości, FAQ), żeby algorytmy Cię polecały',
    seedKeywords: ['widoczność hotelu w ai', 'dane strukturalne schema hotel', 'nowoczesne seo dla obiektów noclegowych'],
    intent: 'informational',
    recommendedFormats: ['guide', 'checklist', 'faq'],
  },
  {
    id: 'b2b-seo-blog-that-sells',
    pillarId: 'local-seo',
    pillarName: 'SEO lokalne obiektów noclegowych',
    category: 'Marketing obiektów',
    topicPrompt: 'Blog na stronie pensjonatu lub domków: o czym pisać, żeby przyciągać gości gotowych do rezerwacji, a nie przypadkowych czytelników',
    seedKeywords: ['blog na stronie hotelu czy warto', 'treści seo dla obiektu noclegowego', 'marketing treści pensjonat'],
    intent: 'informational',
    recommendedFormats: ['mistakes', 'playbook', 'guide'],
  },

  // PILLAR 4: WEBSITE UX & CONVERSION (Strona WWW obiektu)
  {
    id: 'b2b-web-mobile-booking-experience',
    pillarId: 'website-cro',
    pillarName: 'Strona WWW i konwersja',
    category: 'Technologia',
    topicPrompt: 'Ponad 75% gości przegląda noclegi na telefonie: audyt mobilnej wersji strony pensjonatu — co najczęściej zniechęca do kliknięcia „Rezerwuj”',
    seedKeywords: ['strona mobilna dla pensjonatu', 'dlaczego strona hotelu nie sprzedaje', 'audyt strony obiektu noclegowego'],
    intent: 'commercial',
    recommendedFormats: ['audit', 'checklist', 'mistakes'],
  },
  {
    id: 'b2b-web-photography-gallery',
    pillarId: 'website-cro',
    pillarName: 'Strona WWW i konwersja',
    category: 'Marketing obiektów',
    topicPrompt: 'Zdjęcia na stronie domków i pensjonatu: kolejność w galerii, formaty, optymalizacja wagi plików i kadry, które realnie podnoszą liczbę zapytań',
    seedKeywords: ['zdjęcia obiektu noclegowego na stronę', 'fotografia wnętrz pensjonat poradnik', 'galeria zdjęć na stronie hotelu'],
    intent: 'informational',
    recommendedFormats: ['checklist', 'mistakes', 'guide'],
  },
  {
    id: 'b2b-web-pricing-page-design',
    pillarId: 'website-cro',
    pillarName: 'Strona WWW i konwersja',
    category: 'Zarabianie na wynajmie',
    topicPrompt: 'Cennik na stronie obiektu: dlaczego tabelka „od 150 zł” bez kalendarza generuje dziesiątki pustych telefonów i jak pokazać ceny czytelnie',
    seedKeywords: ['jak zrobić cennik na stronie pensjonatu', 'kalendarz dostępności na stronie www', 'cennik domków na stronie'],
    intent: 'commercial',
    recommendedFormats: ['audit', 'comparison', 'mistakes'],
  },
  {
    id: 'b2b-web-subscription-vs-agency',
    pillarId: 'website-cro',
    pillarName: 'Strona WWW i konwersja',
    category: 'Porady biznesowe',
    topicPrompt: 'Strona internetowa dla obiektu w abonamencie vs jednorazowe zlecenie agencji vs kreator (Wix/WordPress) — koszty w skali 3 lat',
    seedKeywords: ['ile kosztuje strona dla pensjonatu', 'strona dla domków w abonamencie', 'wordpress czy dedykowana strona dla hotelu'],
    intent: 'comparison',
    recommendedFormats: ['comparison', 'calculator', 'faq'],
  },

  // PILLAR 5: CHANNEL MANAGER & OPERATIONS (Automatyzacja i operacje)
  {
    id: 'b2b-ops-api-vs-ical',
    pillarId: 'channel-operations',
    pillarName: 'Channel Manager i automatyzacja',
    category: 'Technologia',
    topicPrompt: 'Synchronizacja kalendarzy przez API (Channel Manager) vs linki iCal — kiedy iCal wystarczy, a kiedy grozi kosztownym overbookingiem',
    seedKeywords: ['channel manager czy ical', 'synchronizacja kalendarzy booking airbnb', 'jak uniknąć overbookingu'],
    intent: 'comparison',
    recommendedFormats: ['comparison', 'faq', 'mistakes'],
  },
  {
    id: 'b2b-ops-overbooking-protocol',
    pillarId: 'channel-operations',
    pillarName: 'Channel Manager i automatyzacja',
    category: 'Porady biznesowe',
    topicPrompt: 'Podwójna rezerwacja (overbooking) w szczycie sezonu: ile kosztuje relokacja gościa i jak ustawić bufor, synchronizację i procedurę awaryjną',
    seedKeywords: ['overbooking booking com konsekwencje', 'jak zapobiegać podwójnym rezerwacjom', 'synchronizacja rezerwacji pensjonat'],
    intent: 'troubleshooting',
    recommendedFormats: ['guide', 'calculator', 'checklist'],
  },
  {
    id: 'b2b-ops-automated-guest-messaging',
    pillarId: 'channel-operations',
    pillarName: 'Channel Manager i automatyzacja',
    category: 'Technologia',
    topicPrompt: 'Automatyzacja komunikacji z gościem (potwierdzenie, instrukcja dojazdu, kod do zamka, prośba o opinię) — jak odzyskać 8–10 godzin tygodniowo',
    seedKeywords: ['automatyczne wiadomości do gości noclegi', 'automatyzacja obsługi pensjonatu', 'instrukcja zameldowania sms email'],
    intent: 'informational',
    recommendedFormats: ['guide', 'playbook', 'checklist'],
  },
  {
    id: 'b2b-ops-self-checkin-locks',
    pillarId: 'channel-operations',
    pillarName: 'Channel Manager i automatyzacja',
    category: 'Technologia',
    topicPrompt: 'Self check-in, zamki kodowe i skrytki na klucze w polskich domkach i apartamentach — koszty wdrożenia, bezpieczeństwo i reakcje gości',
    seedKeywords: ['self check-in w domkach i apartamentach', 'zamek na kod do wynajmu krótkoterminowego', 'bezobsługowe zameldowanie pensjonat'],
    intent: 'commercial',
    recommendedFormats: ['comparison', 'calculator', 'faq'],
  },
  {
    id: 'b2b-ops-online-registration-card',
    pillarId: 'channel-operations',
    pillarName: 'Channel Manager i automatyzacja',
    category: 'Technologia',
    topicPrompt: 'Karta meldunkowa online przed przyjazdem: jak wyeliminować papierologię na recepcji, ułatwić opłatę miejscową i uporządkować dane gości',
    seedKeywords: ['karta meldunkowa online noclegi', 'elektroniczne zameldowanie apartamenty', 'usprawnienie recepcji w pensjonacie'],
    intent: 'informational',
    recommendedFormats: ['guide', 'faq', 'checklist'],
  },

  // PILLAR 6: REVENUE & PRICING (Cenniki i sezonowość)
  {
    id: 'b2b-rev-dynamic-pricing',
    pillarId: 'revenue-pricing',
    pillarName: 'Polityka cenowa i sezonowość',
    category: 'Zarabianie na wynajmie',
    topicPrompt: 'Stały cennik vs elastyczne ceny w obiekcie noclegowym: kiedy podnosić stawki na długie weekendy i ferie, a kiedy użyć rabatów za długość pobytu',
    seedKeywords: ['jak ustalić ceny w pensjonacie', 'dynamiczne ceny wynajem krótkoterminowy', 'cennik sezonowy domki'],
    intent: 'informational',
    recommendedFormats: ['calculator', 'guide', 'mistakes'],
  },
  {
    id: 'b2b-rev-min-stay-orphan-nights',
    pillarId: 'revenue-pricing',
    pillarName: 'Polityka cenowa i sezonowość',
    category: 'Sezon i strategia',
    topicPrompt: 'Minimalna długość pobytu i „dziury” w kalendarzu (orphan nights) — jak zarządzać restrykcjami, żeby nie blokować zysku w sezonie',
    seedKeywords: ['minimalna długość pobytu noclegi', 'jak zapełnić luki w kalendarzu rezerwacji', 'zarządzanie kalendarzem wynajmu'],
    intent: 'troubleshooting',
    recommendedFormats: ['playbook', 'calculator', 'mistakes'],
  },
  {
    id: 'b2b-rev-offseason-packages',
    pillarId: 'revenue-pricing',
    pillarName: 'Polityka cenowa i sezonowość',
    category: 'Sezon i strategia',
    topicPrompt: 'Jak sprzedawać terminy poza szczytem (marzec, kwiecień, listopad) bez psucia ceny bazowej: pakiety midweek, workation, vouchery i pobyty z balią',
    seedKeywords: ['jak przyciągnąć gości poza sezonem', 'pakiety pobytowe w pensjonacie', 'workation w górach oferta obiektu'],
    intent: 'informational',
    recommendedFormats: ['playbook', 'guide', 'comparison'],
  },
  {
    id: 'b2b-rev-upselling-extras',
    pillarId: 'revenue-pricing',
    pillarName: 'Polityka cenowa i sezonowość',
    category: 'Zarabianie na wynajmie',
    topicPrompt: 'Usługi dodatkowe w domkach i pensjonacie (balia, sauna, drewno, wczesny check-in, kosz śniadaniowy, pobyt psa) — jak wycenić i sprzedawać w formularzu rezerwacji',
    seedKeywords: ['upselling w hotelu i pensjonacie', 'dodatkowe opłaty w domkach na wynajem', 'jak zwiększyć wartość rezerwacji'],
    intent: 'informational',
    recommendedFormats: ['calculator', 'guide', 'checklist'],
  },

  // PILLAR 7: GUEST RETENTION & TRUST (Opinie i powracający goście)
  {
    id: 'b2b-ret-reviews-system',
    pillarId: 'guest-retention',
    pillarName: 'Opinie i powracający goście',
    category: 'Marketing obiektów',
    topicPrompt: 'System zbierania opinii po pobycie: kiedy wysłać prośbę, jak reagować na niesprawiedliwą ocenę i jak opinie wpływają na wybór strony bezpośredniej',
    seedKeywords: ['jak zbierać opinie google w pensjonacie', 'odpowiedź na negatywną opinię gościa', 'znaczenie opinii dla rezerwacji bezpośrednich'],
    intent: 'informational',
    recommendedFormats: ['guide', 'mistakes', 'faq'],
  },
  {
    id: 'b2b-ret-returning-guests-db',
    pillarId: 'guest-retention',
    pillarName: 'Opinie i powracający goście',
    category: 'Marketing obiektów',
    topicPrompt: 'Powracający goście jako najtańszy kanał sprzedaży: legalna baza kontaktów (RODO), kod rabatowy na drugi pobyt i 3 kampanie rocznie, które zapełniają ferie i lato',
    seedKeywords: ['jak budować bazę powracających gości', 'email marketing dla obiektu noclegowego', 'newsletter pensjonat rodo'],
    intent: 'informational',
    recommendedFormats: ['playbook', 'calculator', 'guide'],
  },
  {
    id: 'b2b-ret-vouchers-giftcards',
    pillarId: 'guest-retention',
    pillarName: 'Opinie i powracający goście',
    category: 'Zarabianie na wynajmie',
    topicPrompt: 'Vouchery pobytowe na stronie obiektu (Święta, Walentynki, rocznice): jak je wycenić, jakie zasady ważności wpisać i jak poprawiają płynność przed sezonem',
    seedKeywords: ['vouchery pobytowe sprzedaż na stronie', 'bon podarunkowy na nocleg regulamin', 'jak sprzedawać vouchery w pensjonacie'],
    intent: 'commercial',
    recommendedFormats: ['guide', 'checklist', 'faq'],
  },
  {
    id: 'b2b-ret-local-partnerships',
    pillarId: 'guest-retention',
    pillarName: 'Opinie i powracający goście',
    category: 'Porady biznesowe',
    topicPrompt: 'Lokalne partnerstwa bez prowizji (termy, wypożyczalnie nart/rowerów, instruktorzy, karczmy) — jak zamienić je w przewagę pakietową własnej strony',
    seedKeywords: ['współpraca lokalna obiekt noclegowy', 'pakiety z termami pensjonat', 'jak wyróżnić ofertę domków'],
    intent: 'informational',
    recommendedFormats: ['playbook', 'guide', 'checklist'],
  },

  // PILLAR 8: LEGAL, TAX & OPERATIONS PROTECTION (Prawo i formalności)
  {
    id: 'b2b-legal-short-term-taxes',
    pillarId: 'legal-finance',
    pillarName: 'Prawo, podatki i bezpieczeństwo',
    category: 'Prawo i formalności',
    topicPrompt: 'Najem krótkoterminowy a rozliczenia: najem prywatny, działalność gospodarcza, ryczałt, VAT 8% i kasa fiskalna — na co uważać z księgowym',
    seedKeywords: ['najem krótkoterminowy podatki ryczałt', 'vat na usługi noclegowe 8 procent', 'kasa fiskalna wynajem domków'],
    intent: 'informational',
    recommendedFormats: ['faq', 'mistakes', 'checklist'],
  },
  {
    id: 'b2b-legal-terms-privacy-site',
    pillarId: 'legal-finance',
    pillarName: 'Prawo, podatki i bezpieczeństwo',
    category: 'Prawo i formalności',
    topicPrompt: 'Regulamin pobytu, polityka prywatności RODO i informacja o braku prawa odstąpienia (art. 38 pkt 12) na stronie obiektu noclegowego — obowiązkowa checklista',
    seedKeywords: ['regulamin rezerwacji noclegu wzór elementy', 'rodo w pensjonacie obowiązki', 'zwrot zadatku a prawo konsumenckie noclegi'],
    intent: 'informational',
    recommendedFormats: ['checklist', 'faq', 'audit'],
  },
  {
    id: 'b2b-legal-damage-deposits-rules',
    pillarId: 'legal-finance',
    pillarName: 'Prawo, podatki i bezpieczeństwo',
    category: 'Prawo i formalności',
    topicPrompt: 'Kaucja zwrotna, cisza nocna, niezgłoszone osoby i szkody w domku lub apartamencie — jak zabezpieczyć obiekt procedurą przed przyjazdem',
    seedKeywords: ['kaucja w domkach na wynajem', 'zniszczenia przez gości pensjonat procedura', 'regulamin obiektu noclegowego kaucja'],
    intent: 'troubleshooting',
    recommendedFormats: ['guide', 'checklist', 'mistakes'],
  },
  {
    id: 'b2b-legal-domain-ownership',
    pillarId: 'legal-finance',
    pillarName: 'Prawo, podatki i bezpieczeństwo',
    category: 'Technologia',
    topicPrompt: 'Własność domeny, poczty i strony WWW obiektu noclegowego — dlaczego rejestracja domeny na agencję bywa pułapką i jak zabezpieczyć dostęp',
    seedKeywords: ['własność domeny strony internetowej', 'przeniesienie strony pensjonatu authinfo', 'bezpieczeństwo strony obiektu noclegowego'],
    intent: 'informational',
    recommendedFormats: ['mistakes', 'checklist', 'faq'],
  },
];

// ─────────────────────────────────────────────────────────────
// DYNAMIC B2C CLUSTER GENERATOR (8 Pillars customized per client!)
// Guarantees every B2C property covers diverse SEO intents & keywords
// ─────────────────────────────────────────────────────────────

export function buildB2CClustersForClient(client: ClientConfig): TopicCluster[] {
  const shortLoc = client.location.split(/[,/(]/)[0].trim();
  const attractions = client.attractionsList.length > 0
    ? client.attractionsList
    : [`okolice ${shortLoc}`];

  const primaryAttraction = attractions[0];
  const secondaryAttraction = attractions[1] || attractions[0];
  const tertiaryAttraction = attractions[2] || attractions[0];

  const kw = (idx: number, fallback: string) =>
    client.keywords[idx % Math.max(1, client.keywords.length)] || fallback;

  return [
    {
      id: 'b2c-trails-specific',
      pillarId: 'trails-outdoor',
      pillarName: 'Szlaki i aktywność w terenie',
      category: 'Atrakcje i szlaki',
      topicPrompt: `Praktyczny przewodnik po konkretnej trasie lub wyjściu w okolicach: ${primaryAttraction} (start z ${shortLoc}, czasy, przewyższenia, parking, warianty trasy)`,
      seedKeywords: [kw(0, `szlaki ${shortLoc}`), `${primaryAttraction.split('(')[0].trim()}`],
      intent: 'local_guide',
      recommendedFormats: ['guide', 'local_itinerary', 'checklist'],
    },
    {
      id: 'b2c-trails-less-crowded',
      pillarId: 'trails-outdoor',
      pillarName: 'Szlaki i aktywność w terenie',
      category: 'Atrakcje i szlaki',
      topicPrompt: `Mniej oczywiste trasy, punkty widokowe i spacery w okolicach ${shortLoc}, które pozwalają ominąć największe tłumy i kolejki`,
      seedKeywords: [kw(1, `spokojne szlaki ${shortLoc}`), `gdzie na spacer ${shortLoc} bez tłumów`],
      intent: 'local_guide',
      recommendedFormats: ['mistakes', 'comparison', 'guide'],
    },
    {
      id: 'b2c-family-kids',
      pillarId: 'family-kids',
      pillarName: 'Wyjazd rodzinny z dziećmi',
      category: 'Przewodnik po okolicy',
      topicPrompt: `Rodzinny pobyt z dziećmi w ${shortLoc} (baza: ${client.clientType}) — bezpieczne trasy, atrakcje na pół dnia i realna logistyka z maluchami`,
      seedKeywords: [kw(2, `noclegi z dziećmi ${shortLoc}`), `atrakcje dla dzieci ${shortLoc}`],
      intent: 'local_guide',
      recommendedFormats: ['local_itinerary', 'comparison', 'guide'],
    },
    {
      id: 'b2c-rainy-day-wellness',
      pillarId: 'rainy-day-wellness',
      pillarName: 'Pogoda w kratkę, relaks i wellness',
      category: 'Praktyczne porady',
      topicPrompt: `Co robić w ${shortLoc} i okolicy, gdy pada deszcz, wieje halny albo nie chce się wychodzić na długi szlak (w tym ${secondaryAttraction} i relaks w ${client.clientType})`,
      seedKeywords: [`co robić w deszcz ${shortLoc}`, kw(3, `atrakcje na niepogodę ${shortLoc}`)],
      intent: 'informational',
      recommendedFormats: ['comparison', 'guide', 'local_itinerary'],
    },
    {
      id: 'b2c-food-regional',
      pillarId: 'food-local-culture',
      pillarName: 'Kuchnia regionalna i lokalny klimat',
      category: 'Kuchnia i tradycja',
      topicPrompt: `Gdzie i co zjeść w okolicach ${shortLoc}: regionalne potrawy, uczciwe karczmy/bacówki, zakupy lokalnych produktów i na co uważać w turystycznych miejscach`,
      seedKeywords: [`gdzie zjeść ${shortLoc}`, `regionalna kuchnia ${shortLoc}`],
      intent: 'local_guide',
      recommendedFormats: ['guide', 'mistakes', 'faq'],
    },
    {
      id: 'b2c-logistics-transport-parking',
      pillarId: 'practical-logistics',
      pillarName: 'Logistyka, dojazd i parkowanie',
      category: 'Praktyczne porady',
      topicPrompt: `Dojazd, parkowanie, bilety wstępu i poruszanie się wokół ${shortLoc} (w tym dojazd do: ${tertiaryAttraction}) — praktyczny poradnik przed przyjazdem`,
      seedKeywords: [`dojazd i parkingi ${shortLoc}`, kw(0, `wyjazd ${shortLoc} porady`)],
      intent: 'informational',
      recommendedFormats: ['checklist', 'faq', 'mistakes'],
    },
    {
      id: 'b2c-weekend-itinerary',
      pillarId: 'trip-itineraries',
      pillarName: 'Gotowe plany pobytu',
      category: 'Przewodnik po okolicy',
      topicPrompt: `Gotowy plan na 3-dniowy weekend w ${shortLoc} (nocleg w ${client.clientType}) łączący ${primaryAttraction} i ${secondaryAttraction} bez nerwowego biegania`,
      seedKeywords: [`weekend ${shortLoc} plan`, kw(1, `co zobaczyć w ${shortLoc}`)],
      intent: 'local_guide',
      recommendedFormats: ['local_itinerary', 'guide'],
    },
    {
      id: 'b2c-couples-slow-reset',
      pillarId: 'audience-niches',
      pillarName: 'Pobyty tematyczne (pary, workation, grupy)',
      category: 'Przewodnik po okolicy',
      topicPrompt: `Wyjazd we dwoje lub spokojny reset w ${shortLoc} — jak zaplanować kameralny pobyt z noclegiem w ${client.clientType}, wschodem/zachodem słońca i wieczornym odpoczynkiem`,
      seedKeywords: [`weekend we dwoje ${shortLoc}`, kw(2, `spokojny nocleg ${shortLoc}`)],
      intent: 'commercial',
      recommendedFormats: ['local_itinerary', 'guide', 'faq'],
    },
    {
      id: 'b2c-workation-midweek',
      pillarId: 'audience-niches',
      pillarName: 'Pobyty tematyczne (pary, workation, grupy)',
      category: 'Praktyczne porady',
      topicPrompt: `Praca zdalna (workation) lub wyjazd w środku tygodnia do ${shortLoc} — zalety pobytu poza weekendem, poranne spacery przed pracą i logistyka`,
      seedKeywords: [`workation ${shortLoc}`, `pobyt w tygodniu ${shortLoc}`],
      intent: 'commercial',
      recommendedFormats: ['guide', 'comparison', 'faq'],
    },
    {
      id: 'b2c-seasonal-preparation',
      pillarId: 'seasonal-microguides',
      pillarName: 'Przewodnik sezonowy i pakowanie',
      category: 'Praktyczne porady',
      topicPrompt: `Jak przygotować się na aktualny sezon w ${shortLoc}: realne warunki na trasach, pakowanie plecaka/bagażnika, godziny otwarcia i czego pilnować przy obecnej pogodzie`,
      seedKeywords: [`co zabrać w góry ${shortLoc}`, kw(3, `warunki na szlakach ${shortLoc}`)],
      intent: 'informational',
      recommendedFormats: ['checklist', 'faq', 'mistakes'],
    },
    {
      id: 'b2c-choosing-accommodation',
      pillarId: 'practical-logistics',
      pillarName: 'Logistyka, dojazd i parkowanie',
      category: 'Praktyczne porady',
      topicPrompt: `Na co zwrócić uwagę wybierając nocleg w okolicach ${shortLoc} (lokalizacja względem ${primaryAttraction}, dojazd, udogodnienia, rezerwacja bezpośrednia vs portale)`,
      seedKeywords: [kw(0, `nocleg ${shortLoc}`), kw(1, `${client.clientType} ${shortLoc}`)],
      intent: 'commercial',
      recommendedFormats: ['checklist', 'comparison', 'faq'],
    },
  ];
}

// ─────────────────────────────────────────────────────────────
// SMART ANTI-REPETITION TOPIC, FORMAT, HOOK & KEYWORD SELECTOR
// Uses BOTH real GitHub repo inventory AND rich history.json!
// ─────────────────────────────────────────────────────────────

export function selectNextTopic(
  client: ClientConfig,
  isB2B: boolean,
  history: HistoryEntry[],
  repoPosts: PublishedPostSummary[],
  date: Date
): TopicSelection {
  const clusters = isB2B ? B2B_TOPIC_CLUSTERS : buildB2CClustersForClient(client);
  const formats = isB2B ? B2B_FORMATS : B2C_FORMATS;
  const currentMonth = date.getMonth();

  // Merge recent titles from both local history and real GitHub posts (deduplicated)
  const allPastTitles: string[] = [];
  const seenNormalized = new Set<string>();
  const addTitle = (t?: string) => {
    if (!t) return;
    const norm = normalizePolish(t);
    if (norm && !seenNormalized.has(norm)) {
      seenNormalized.add(norm);
      allPastTitles.push(t);
    }
  };

  // Most recent history entries first
  const recentHistory = [...history].reverse();
  for (const h of recentHistory) addTitle(h.title);
  for (const p of repoPosts) addTitle(p.title);

  // Track recent clusters, pillars, formats, hooks from structured history
  const recentClusterIds = recentHistory.slice(0, 12).map(h => h.clusterId).filter(Boolean) as string[];
  const recentPillarIds = recentHistory.slice(0, 4).map(h => h.pillarId).filter(Boolean) as string[];
  const recentFormatIds = recentHistory.slice(0, 4).map(h => h.formatId).filter(Boolean) as string[];
  const recentHookIds = recentHistory.slice(0, 4).map(h => h.openingHookId).filter(Boolean) as string[];

  // Also check recency against the last 10 repo titles using Polish stems
  const last10Titles = allPastTitles.slice(0, 10);
  const last30Titles = allPastTitles.slice(0, 30);

  const scored = clusters.map(cluster => {
    let score = 100;
    const reasons: string[] = [];

    // 1. Hard cooldown on exact clusterId in structured history
    const clusterPos = recentClusterIds.indexOf(cluster.id);
    if (clusterPos !== -1) {
      const penalty = Math.max(40, 120 - clusterPos * 8);
      score -= penalty;
      reasons.push(`cluster used ${clusterPos + 1} runs ago (-${penalty})`);
    }

    // 2. Pillar diversity: strongly penalize pillar used in last 3 runs
    const pillarPos = recentPillarIds.indexOf(cluster.pillarId);
    if (pillarPos !== -1) {
      const penalty = pillarPos === 0 ? 55 : pillarPos === 1 ? 35 : 20;
      score -= penalty;
      reasons.push(`pillar "${cluster.pillarId}" used ${pillarPos + 1} runs ago (-${penalty})`);
    }

    // 3. Stem-aware similarity against real GitHub + history titles (catches Polish inflections!)
    const clusterText = `${cluster.topicPrompt} ${cluster.seedKeywords.join(' ')}`;
    let maxRecentSim = 0;
    for (let i = 0; i < last10Titles.length; i++) {
      const sim = computeStemSimilarity(clusterText, last10Titles[i]);
      if (sim > maxRecentSim) maxRecentSim = sim;
      if (sim >= 0.25) {
        const recencyWeight = i < 3 ? 90 : i < 6 ? 60 : 35;
        score -= Math.round(sim * recencyWeight);
      }
    }
    if (maxRecentSim >= 0.25) {
      reasons.push(`stem overlap ${(maxRecentSim * 100).toFixed(0)}% with recent post`);
    }

    // Also count total saturation in last 30 titles so over-covered topics naturally cool down
    let saturationHits = 0;
    for (const title of last30Titles) {
      if (computeStemSimilarity(clusterText, title) >= 0.22) {
        saturationHits++;
      }
    }
    if (saturationHits > 0) {
      score -= saturationHits * 12;
      reasons.push(`saturated ${saturationHits}x in last 30 posts`);
    }

    // 4. Seasonal bonus if applicable
    if (cluster.seasonMonths && cluster.seasonMonths.includes(currentMonth)) {
      score += 12;
      reasons.push('seasonal boost (+12)');
    }

    // 5. PER-CLUSTER deterministic tie-breaker (FIXED: previously dateHash was identical for every cluster!)
    const dateKey = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}-${history.length}-${client.clientId}-${cluster.id}`;
    const tieBreaker = hashString(dateKey) % 15;
    score += tieBreaker;

    return { cluster, score, reasons };
  });

  scored.sort((a, b) => b.score - a.score);
  const chosen = scored[0];

  // Select Format: prefer cluster's recommendedFormats that weren't used in last 3 runs
  const eligibleFormats = formats.filter(f => !recentFormatIds.slice(0, 3).includes(f.id));
  const poolFormats = eligibleFormats.length > 0 ? eligibleFormats : formats;
  const preferredFormats = poolFormats.filter(f => chosen.cluster.recommendedFormats.includes(f.id));
  const finalFormatPool = preferredFormats.length > 0 ? preferredFormats : poolFormats;
  const formatIdx = hashString(`${client.clientId}-${date.toISOString().slice(0, 10)}-${history.length}-fmt`) % finalFormatPool.length;
  const selectedFormat = finalFormatPool[formatIdx];

  // Select Opening Hook: never repeat last 3 opening hooks
  const eligibleHooks = OPENING_HOOKS.filter(h => !recentHookIds.slice(0, 3).includes(h.id));
  const hookPool = eligibleHooks.length > 0 ? eligibleHooks : OPENING_HOOKS;
  const hookIdx = hashString(`${client.clientId}-${date.toISOString().slice(0, 10)}-${history.length}-hook`) % hookPool.length;
  const selectedHook = hookPool[hookIdx];

  // Select Focus Keyword: prioritize least-recently-used keyword between cluster seedKeywords & client.keywords
  const candidateKeywords = Array.from(
    new Set([
      ...chosen.cluster.seedKeywords,
      ...client.keywords.filter(k => computeStemSimilarity(k, chosen.cluster.topicPrompt) >= 0.08),
    ])
  );
  const kwPool = candidateKeywords.length > 0 ? candidateKeywords : chosen.cluster.seedKeywords;
  const scoredKeywords = kwPool.map(kw => {
    const recentUsage = recentHistory
      .slice(0, 10)
      .filter(h => h.primaryKeyword && computeStemSimilarity(h.primaryKeyword, kw) >= 0.45).length;
    const titleUsage = last10Titles.filter(t => computeStemSimilarity(t, kw) >= 0.4).length;
    return {
      kw,
      penalty: recentUsage * 50 + titleUsage * 20 + (hashString(`${kw}-${history.length}`) % 7),
    };
  });
  scoredKeywords.sort((a, b) => a.penalty - b.penalty);
  const focusKeyword = scoredKeywords[0]?.kw || chosen.cluster.seedKeywords[0];

  return {
    cluster: chosen.cluster,
    format: selectedFormat,
    openingHook: selectedHook,
    focusKeyword,
    selectionReason: `score=${chosen.score} (${chosen.reasons.join('; ') || 'fresh cluster'})`,
  };
}

/**
 * Find up to `limit` real existing posts from the repository that are semantically relevant
 * to the chosen cluster/keyword for genuine SEO internal linking.
 */
export function pickInternalLinkCandidates(
  cluster: TopicCluster,
  focusKeyword: string,
  repoPosts: PublishedPostSummary[],
  blogBasePath: string = '/blog',
  limit: number = 4
): Array<{ slug: string; title: string; urlPath: string; score: number }> {
  const query = `${cluster.topicPrompt} ${focusKeyword} ${cluster.seedKeywords.join(' ')}`;

  const scored = repoPosts
    .filter(p => p.slug && p.title && /^[a-z0-9-]+$/.test(p.slug))
    .map(post => {
      const sim = computeStemSimilarity(query, `${post.title} ${post.category || ''} ${post.description || ''}`);
      // Prefer moderate relevance (related cluster, not near-duplicate!)
      const categoryBonus = post.category && post.category === cluster.category ? 0.12 : 0;
      const duplicatePenalty = sim > 0.65 ? -0.4 : 0;
      return {
        slug: post.slug,
        title: post.title,
        urlPath: `${blogBasePath.replace(/\/+$/, '')}/${post.slug}`,
        score: sim + categoryBonus + duplicatePenalty,
      };
    })
    .filter(item => item.score > 0.05)
    .sort((a, b) => b.score - a.score);

  // If repo has posts but low lexical match, fallback to latest unique posts
  if (scored.length === 0 && repoPosts.length > 0) {
    return repoPosts
      .filter(p => p.slug && p.title && /^[a-z0-9-]+$/.test(p.slug))
      .slice(0, Math.min(limit, 2))
      .map(post => ({
        slug: post.slug,
        title: post.title,
        urlPath: `${blogBasePath.replace(/\/+$/, '')}/${post.slug}`,
        score: 0.01,
      }));
  }

  return scored.slice(0, limit);
}
