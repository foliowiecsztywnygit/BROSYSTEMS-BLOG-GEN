import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import cron from 'node-cron';

import { ClientConfig, getPublishMode, isB2BClient } from '../src/config';
import { buildFrontmatter, ensureUniqueSlug, ExistingArticle, GeneratedArticle } from '../src/github';
import { B2B_VALID_CATEGORIES, sanitizeArticle, validateArticle } from '../src/quality';
import { selectNextTopic, TopicBrief } from '../src/topics';

const mockB2BClient: ClientConfig = {
  clientId: 'brosystems',
  clientName: 'BROSYSTEMS - Krzysztof Żebrowski',
  clientType: 'Twórca stron www i systemów rezerwacji (B2B)',
  location: 'Polska',
  attractionsList: ['Rezerwacje bezpośrednie', 'Hotres', 'Roomadmin'],
  keywords: ['strony dla pensjonatów', 'system rezerwacji na stronę'],
  githubRepo: 'foliowiecsztywnygit/BROSYSTEMS-LANDING',
  destinationFolder: 'src/content/blog',
  cronSchedule: '0 9 * * 2,5',
  publishMode: 'pr',
  topicsFile: 'config/topics/brosystems.json',
};

const mockB2CClient: ClientConfig = {
  clientId: 'mlynowka-domek-przy-mlynie',
  clientName: 'Młynówka — Domek przy Młynie',
  clientType: 'całoroczny drewniany domek',
  location: 'Krościenko nad Dunajcem, Pieniny',
  attractionsList: ['Trzy Korony', 'Spływ Przełomem Dunajca', 'Droga Pienińska'],
  keywords: ['domek do wynajęcia Krościenko nad Dunajcem', 'nocleg Pieniny'],
  githubRepo: 'foliowiecsztywnygit/mlynowka-domek-przy-mlynie',
  destinationFolder: 'src/content/blog',
  cronSchedule: '0 12 * * 3',
  publishMode: 'direct',
};

const sampleTopic: TopicBrief = {
  id: 'b2b-google-free-booking-links',
  pillar: 'widocznosc-google',
  category: 'Marketing obiektów',
  primaryKeyword: 'Google Free Booking Links dla pensjonatu',
  secondaryKeywords: ['darmowe linki rezerwacyjne Google'],
  searchIntent: 'howto',
  format: 'poradnik-wdrozeniowy',
  titleIdea: 'Google Free Booking Links — jak podpiąć własną stronę noclegową do Map Google bez prowizji',
  targetAngle: 'Konkretny poradnik wdrożeniowy.',
  minWords: 1000,
};

function makeLongBody(extraParagraph = ''): string {
  const paragraph =
    'Darmowe linki rezerwacyjne w Google (Google Free Booking Links) pozwalają wyświetlać cenę z własnej strony obiektu noclegowego bezpośrednio w wizytówce w Mapach Google, tuż pod płatnymi linkami pośredników OTA. Dzięki połączeniu przez partnerski silnik rezerwacji gość trafia prosto do Twojego kalendarza online, bez prowizji portalu i bez zbędnego pośrednictwa. ';
  const section = (title: string) =>
    `## ${title}\n\n${paragraph.repeat(5)}\n\n${extraParagraph ? `${extraParagraph}\n\n` : ''}`;

  return [
    'Google Free Booking Links dla pensjonatu to dziś jeden z najbardziej niedocenianych sposobów na przejęcie gości, którzy już wpisali nazwę Twojego obiektu w wyszukiwarkę. Zobacz, jak uruchomić integrację krok po kroku.',
    section('Czym są Google Free Booking Links i gdzie się wyświetlają'),
    section('Jakie systemy rezerwacji wspierają darmowe linki w Polsce'),
    section('Konfiguracja Profilu Firmy w Google i synchronizacja cen'),
    '| Element | Link z Booking.com | Google Free Booking Link |\n|---|---|---|\n| Prowizja OTA | ok. 15% | 0% |\n| Miejsce finalizacji | Portal pośrednika | Własny silnik rezerwacji |',
    section('Najczęstsze błędy podczas podłączania feedu cenowego'),
    'Więcej o technicznej strukturze podstron przeczytasz w naszym wpisie o [lokalnym SEO dla obiektów](/blog/lokalne-seo-pensjonat).',
    '**[Podłącz własną stronę do Google Free Booking Links bez prowizji →](/oferta)**',
    '*Autor: Krzysztof Żebrowski*',
  ].join('\n\n');
}

test('config/clients.json has valid crons, no duplicate cron times, and PR mode for brosystems', async () => {
  const raw = await fs.readFile(path.resolve(process.cwd(), 'config/clients.json'), 'utf-8');
  const clients = JSON.parse(raw) as ClientConfig[];

  assert.ok(clients.length >= 8, 'Expected at least 8 clients');

  const cronSet = new Set<string>();
  for (const client of clients) {
    assert.equal(cron.validate(client.cronSchedule), true, `Invalid cron for ${client.clientId}`);
    assert.equal(
      cronSet.has(client.cronSchedule),
      false,
      `Duplicate cron schedule "${client.cronSchedule}" detected on ${client.clientId}`
    );
    cronSet.add(client.cronSchedule);
  }

  const brosystems = clients.find((c) => c.clientId === 'brosystems');
  assert.ok(brosystems, 'brosystems client must exist');
  assert.equal(isB2BClient(brosystems), true);
  assert.equal(getPublishMode(brosystems), 'pr');
  assert.notEqual(brosystems.cronSchedule, '0 9 * * *', 'brosystems must not spam daily');
});

test('config/topics/brosystems.json contains 30 clean topics with zero fake case studies', async () => {
  const raw = await fs.readFile(path.resolve(process.cwd(), 'config/topics/brosystems.json'), 'utf-8');
  const topics = JSON.parse(raw) as TopicBrief[];

  assert.ok(topics.length >= 25, 'Expected at least 25 B2B topics');
  const ids = new Set<string>();
  for (const t of topics) {
    assert.equal(ids.has(t.id), false, `Duplicate topic id: ${t.id}`);
    ids.add(t.id);
    assert.ok(
      B2B_VALID_CATEGORIES.includes(t.category),
      `Invalid category "${t.category}" on topic ${t.id}`
    );
    assert.equal(
      /marek z białki|anna z kościeliska|katarzyna z zakopanego|rozmowa z /i.test(
        `${t.titleIdea} ${t.targetAngle}`
      ),
      false,
      `Fake persona found in topic ${t.id}`
    );
  }
});

test('selectNextTopic skips Google Moja Firma when GMB articles already exist in repo', async () => {
  const existingGmbSpam: ExistingArticle[] = [
    {
      slug: 'profil-firmy-w-google-google-moja-firma-dla-obiektow-noclegowych',
      title: 'Profil Firmy w Google (Google Moja Firma) dla obiektów noclegowych — poradnik',
      path: 'src/content/blog/profil-firmy-w-google-google-moja-firma-dla-obiektow-noclegowych.md',
    },
    {
      slug: 'checklist-google-moja-firma-dla-noclegow',
      title: 'Checklist: Google Moja Firma dla noclegów przed zimą',
      path: 'src/content/blog/checklist-google-moja-firma-dla-noclegow.md',
    },
  ];

  const chosen = await selectNextTopic(mockB2BClient, existingGmbSpam, [], new Date('2026-12-04T09:00:00Z'));
  assert.notEqual(
    chosen.id,
    'b2b-profil-firmy-google-kompletny-przewodnik',
    'Should not select GMB guide when GMB posts already exist'
  );
});

test('Quality Gate rejects fake case studies, raw keyword stuffing, AI slop, and cannibalization', () => {
  const existing: ExistingArticle[] = [
    {
      slug: 'lokalne-seo-pensjonat',
      title: 'Lokalne SEO dla pensjonatu w górach',
      path: 'src/content/blog/lokalne-seo-pensjonat.md',
    },
    {
      slug: 'google-free-booking-links-dla-pensjonatow',
      title: 'Google Free Booking Links — jak podpiąć własną stronę noclegową do Map Google',
      path: 'src/content/blog/google-free-booking-links-dla-pensjonatow.md',
    },
  ];

  const badArticle: GeneratedArticle = {
    title: 'Jak Katarzyna z Zakopanego zdobyła gości dzięki Google Moja Firma hotel',
    metaTitle: 'Jak Katarzyna z Zakopanego wyprzedziła Booking | BROSYSTEMS - Krzysztof Żebrowski',
    metaDescription: 'Dane nie kłamią — prawdziwa historia Katarzyny z Zakopanego.',
    description: 'Dane nie kłamią — prawdziwa historia Katarzyny z Zakopanego.',
    date: '2026-12-04',
    updatedAt: '4 grudnia 2026',
    slug: 'google-free-booking-links-dla-pensjonatow',
    category: 'Marketing obiektów',
    excerpt: 'Dane nie kłamią — sprawdź historię Katarzyny z Zakopanego.',
    markdown_content: makeLongBody('Twoja wizytówka google pensjonat to oaza spokoju i kluczem do sukcesu jest wszystko.'),
  };

  const report = validateArticle(badArticle, mockB2BClient, sampleTopic, existing);
  assert.equal(report.passed, false);
  assert.ok(report.errors.some((e) => e.includes('fikcyjnego case study')));
  assert.ok(report.errors.some((e) => e.includes('keyword stuffing')));
  assert.ok(report.errors.some((e) => e.includes('AI-klisze')));
  assert.ok(report.errors.some((e) => e.includes('kanibalizacji')));
});

test('sanitizeArticle fixes pipe categories, shortens legacy metaTitle suffix, and strips hallucinated internal links', () => {
  const existing: ExistingArticle[] = [
    {
      slug: 'lokalne-seo-pensjonat',
      title: 'Lokalne SEO dla pensjonatu',
      path: 'src/content/blog/lokalne-seo-pensjonat.md',
    },
  ];

  const raw: GeneratedArticle = {
    title: 'Google Free Booking Links dla obiektów noclegowych — poradnik wdrożeniowy',
    metaTitle: 'Google Free Booking Links | BROSYSTEMS - Krzysztof Żebrowski',
    metaDescription: 'Sprawdź jak podłączyć stronę pensjonatu do Google Free Booking Links i zdobywać rezerwacje bez prowizji OTA.',
    description: 'Sprawdź jak podłączyć stronę pensjonatu do Google Free Booking Links i zdobywać rezerwacje bez prowizji OTA.',
    date: '2026-12-04',
    updatedAt: '4 grudnia 2026',
    slug: 'Google Free Booking Links — Poradnik!',
    category: 'Marketing obiektów | Technologia',
    excerpt: 'Jak uruchomić darmowe linki rezerwacyjne w Mapach Google na własnej stronie obiektu noclegowego.',
    relatedSlugs: ['lokalne-seo-pensjonat', 'zmyslony-slug-nie-istnieje'],
    markdown_content: makeLongBody(
      'Zobacz też [zmyślony link](/blog/zmyslony-slug-nie-istnieje) oraz realny [poradnik SEO](/blog/lokalne-seo-pensjonat).'
    ),
  };

  const cleaned = sanitizeArticle(raw, mockB2BClient, sampleTopic, existing);
  assert.equal(cleaned.category, 'Marketing obiektów');
  assert.equal(cleaned.metaTitle, 'Google Free Booking Links | BROSYSTEMS');
  assert.equal(cleaned.slug, 'google-free-booking-links-poradnik');
  assert.deepEqual(cleaned.relatedSlugs, ['lokalne-seo-pensjonat']);
  assert.equal(cleaned.markdown_content.includes('/blog/zmyslony-slug-nie-istnieje'), false);
  assert.equal(cleaned.markdown_content.includes('/blog/lokalne-seo-pensjonat'), true);

  const report = validateArticle(cleaned, mockB2BClient, sampleTopic, existing);
  assert.equal(report.passed, true, `Expected clean article to pass, got errors: ${report.errors.join('; ')}`);
  assert.deepEqual(report.stats.internalLinksVerified, ['/blog/lokalne-seo-pensjonat']);
});

test('buildFrontmatter emits both date+updatedAt and description+excerpt for B2C parser compatibility', () => {
  const b2cArticle: GeneratedArticle = {
    title: 'Wyjazd z dziećmi do Krościenka nad Dunajcem',
    description: 'Praktyczny przewodnik po trasach rodzinnych w Pieninach z noclegiem w Krościenku.',
    excerpt: 'Jak zaplanować spokojny weekend rodzinny w Pieninach.',
    date: '2026-12-04',
    updatedAt: '4 grudnia 2026',
    slug: 'wyjazd-z-dziecmi-kroscienko-pieniny',
    category: 'Przewodnik po okolicy',
    readTime: '6 min',
    markdown_content: 'Treść',
  };

  const fm = buildFrontmatter(b2cArticle, false);
  assert.ok(fm.includes('date: "2026-12-04"'));
  assert.ok(fm.includes('updatedAt: "4 grudnia 2026"'));
  assert.ok(fm.includes('description: "Praktyczny przewodnik'));
  assert.ok(fm.includes('excerpt: "Jak zaplanować'));
});

test('ensureUniqueSlug avoids GitHub 422 collisions when slug already exists', () => {
  const existing: ExistingArticle[] = [
    { slug: 'ferie-zimowe-pieniny', title: 'Ferie', path: 'src/content/blog/ferie-zimowe-pieniny.md' },
  ];
  const unique = ensureUniqueSlug('ferie-zimowe-pieniny', existing);
  assert.notEqual(unique, 'ferie-zimowe-pieniny');
  assert.ok(unique.startsWith('ferie-zimowe-pieniny-'));
});

test('B2C topic selector picks grounded tourist intent rather than random hallucinations', async () => {
  const chosen = await selectNextTopic(mockB2CClient, [], [], new Date('2026-12-04T09:00:00Z'));
  assert.ok(chosen.id.startsWith('mlynowka-domek-przy-mlynie-'));
  assert.ok(chosen.minWords >= 800);
});

test('Opening hook selector rotates across consecutive articles and formats autocomplete queries', async () => {
  const { selectOpeningHook, formatAutocompleteBlock, OPENING_HOOKS } = await import('../src/autocomplete');
  const seen = new Set<string>();
  for (let i = 0; i < OPENING_HOOKS.length; i++) {
    const hook = selectOpeningHook('brosystems', 'topic-a', i);
    seen.add(hook.id);
  }
  assert.equal(seen.size, OPENING_HOOKS.length, 'Should rotate through all opening hooks without repeats');

  const formatted = formatAutocompleteBlock(['jak zwiększyć rezerwacje bezpośrednie', 'channel manager cena']);
  assert.ok(formatted.includes('- jak zwiększyć rezerwacje bezpośrednie'));
  assert.ok(formatAutocompleteBlock([]).includes('brak dodatkowych zapytań'));
});

