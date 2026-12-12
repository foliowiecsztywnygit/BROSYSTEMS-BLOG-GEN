import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeStemSimilarity,
  pickInternalLinkCandidates,
  selectNextTopic,
  stemPolishWord,
} from '../seo/taxonomy';
import { evaluateArticleQuality } from '../seo/qualityGate';
import { buildFrontmatter, disambiguateSlug, parseSimpleFrontmatter } from '../github';
import { sanitizeArticle } from '../openai';
import { SerializedJobQueue } from '../index';
import { ClientConfig, GenerateResult, HistoryEntry, PublishedPostSummary, SeoBrief } from '../types';

const B2B_CLIENT: ClientConfig = {
  clientId: 'brosystems',
  clientName: 'BROSYSTEMS - Krzysztof Żebrowski',
  clientType: 'Twórca stron www i systemów rezerwacji dla obiektów noclegowych (B2B)',
  location: 'Polska (Podhale, Zakopane, Szczyrk)',
  attractionsList: ['Rezerwacje bezpośrednie bez prowizji', 'Channel Manager'],
  keywords: [
    'strony dla pensjonatów',
    'rezerwacje bezpośrednie bez prowizji',
    'channel manager dla pensjonatu',
    'jak uniezależnić się od booking',
  ],
  githubRepo: 'foliowiecsztywnygit/BROSYSTEMS-LANDING',
  destinationFolder: 'src/content/blog',
  cronSchedule: '0 9 * * 1,3,5',
};

const B2C_CLIENT: ClientConfig = {
  clientId: 'mlynowka-domek-przy-mlynie',
  clientName: 'Młynówka — Domek przy Młynie',
  clientType: 'całoroczny drewniany domek 70 m² na wyłączność',
  location: 'Krościenko nad Dunajcem, Pieniny',
  attractionsList: [
    'Żółty szlak na Trzy Korony i Sokolicę',
    'Spływ Przełomem Dunajca',
    'Droga Pienińska do Szczawnicy',
  ],
  keywords: [
    'domek do wynajęcia Krościenko nad Dunajcem',
    'nocleg Krościenko szlak Trzy Korony',
    'spływ Dunajcem noclegi dla rodzin',
    'workation Pieniny szybki internet',
  ],
  githubRepo: 'foliowiecsztywnygit/mlynowka-domek-przy-mlynie',
  destinationFolder: 'src/content/blog',
  cronSchedule: '0 10 * * 3',
};

test('Polish stemmer matches inflected forms and catches historical repeat loops', () => {
  assert.equal(stemPolishWord('współpraca'), stemPolishWord('współpracy'));
  assert.equal(stemPolishWord('sokolica'), stemPolishWord('sokolicy'));

  const gbpSim = computeStemSimilarity(
    'Checklist: Google Moja Firma dla noclegów — 11 punktów na zimę',
    'Google Moja Firma w noclegach — 9 pytań, które zadaje każdy właściciel'
  );
  assert.ok(gbpSim >= 0.4, `Expected high stem similarity for GBP repeats, got ${gbpSim}`);

  const sokolicaSim = computeStemSimilarity(
    'Listopadowy szlak z Krościenka na Trzy Korony i Sokolicę',
    'Listopad na żółtym szlaku: Trzy Korony i Sokolica praktycznie'
  );
  assert.ok(sokolicaSim >= 0.45, `Expected high stem similarity for Sokolica repeats, got ${sokolicaSim}`);
});

test('B2B topic selector never repeats cluster, pillar, format, or opening hook across 15 consecutive runs', () => {
  const history: HistoryEntry[] = [];
  // Seed repo with the exact Nov 10-16 Google Moja Firma spam from real production
  const repoPosts: PublishedPostSummary[] = [
    { slug: 'gmf-1', title: 'Checklist: Google Moja Firma dla noclegów — 11 punktów na zimę', category: 'Marketing obiektów' },
    { slug: 'gmf-2', title: 'Google Moja Firma vs tradycyjna strona WWW — co daje więcej rezerwacji', category: 'Marketing obiektów' },
    { slug: 'gmf-3', title: 'Współpraca lokalna vs pośrednicy online — co naprawdę się opłaca', category: 'Zarabianie na wynajmie' },
    { slug: 'gmf-4', title: 'Współpraca lokalna i sieć partnerów — jak zarabiać w pensjonacie', category: 'Porady biznesowe' },
  ];

  const chosenClusters: string[] = [];
  const chosenPillars: string[] = [];
  const chosenFormats: string[] = [];
  const chosenHooks: string[] = [];

  for (let i = 0; i < 15; i++) {
    const date = new Date(2026, 11, 1 + i * 2);
    const sel = selectNextTopic(B2B_CLIENT, true, history, repoPosts, date);

    // Must not repeat same cluster in consecutive runs (or within last 10 runs!)
    const recent10Clusters = chosenClusters.slice(-10);
    assert.ok(
      !recent10Clusters.includes(sel.cluster.id),
      `Run ${i}: cluster "${sel.cluster.id}" repeated within last 10 runs: ${recent10Clusters.join(', ')}`
    );

    // Must not repeat same pillar back-to-back
    if (chosenPillars.length > 0) {
      assert.notEqual(
        sel.cluster.pillarId,
        chosenPillars[chosenPillars.length - 1],
        `Run ${i}: pillar "${sel.cluster.pillarId}" repeated back-to-back`
      );
    }

    // Must not repeat same format or opening hook in last 3 runs
    assert.ok(
      !chosenFormats.slice(-3).includes(sel.format.id),
      `Run ${i}: format "${sel.format.id}" repeated within last 3 runs`
    );
    assert.ok(
      !chosenHooks.slice(-3).includes(sel.openingHook.id),
      `Run ${i}: opening hook "${sel.openingHook.id}" repeated within last 3 runs`
    );

    chosenClusters.push(sel.cluster.id);
    chosenPillars.push(sel.cluster.pillarId);
    chosenFormats.push(sel.format.id);
    chosenHooks.push(sel.openingHook.id);

    history.push({
      title: sel.cluster.topicPrompt,
      date: date.toISOString().split('T')[0],
      slug: `post-${i}`,
      pillarId: sel.cluster.pillarId,
      clusterId: sel.cluster.id,
      primaryKeyword: sel.focusKeyword,
      formatId: sel.format.id,
      searchIntent: sel.cluster.intent,
      openingHookId: sel.openingHook.id,
    });
  }

  // Should cover at least 6 of 8 B2B pillars in 15 runs
  const uniquePillars = new Set(chosenPillars);
  assert.ok(uniquePillars.size >= 6, `Expected >=6 unique pillars in 15 runs, got ${uniquePillars.size}`);
});

test('B2C topic selector avoids repeating Sokolica/Trzy Korony spam and rotates across pillars', () => {
  const history: HistoryEntry[] = [];
  const repoPosts: PublishedPostSummary[] = [
    { slug: 's1', title: 'Listopadowy szlak z Krościenka na Trzy Korony i Sokolicę' },
    { slug: 's2', title: 'Listopad na żółtym szlaku: Trzy Korony i Sokolica' },
    { slug: 's3', title: 'Sokolica i Trzy Korony jesienią — warunki na szlaku' },
  ];

  const first = selectNextTopic(B2C_CLIENT, false, history, repoPosts, new Date(2026, 11, 12));
  assert.notEqual(
    first.cluster.id,
    'b2c-trails-specific',
    'First B2C run must avoid saturated Trzy Korony/Sokolica cluster'
  );

  const chosenClusters = new Set<string>();
  for (let i = 0; i < 8; i++) {
    const date = new Date(2026, 11, 12 + i * 7);
    const sel = selectNextTopic(B2C_CLIENT, false, history, repoPosts, date);
    assert.ok(!chosenClusters.has(sel.cluster.id), `B2C cluster "${sel.cluster.id}" repeated in 8 weeks`);
    chosenClusters.add(sel.cluster.id);
    history.push({
      title: sel.cluster.topicPrompt,
      date: date.toISOString().split('T')[0],
      pillarId: sel.cluster.pillarId,
      clusterId: sel.cluster.id,
      primaryKeyword: sel.focusKeyword,
      formatId: sel.format.id,
      openingHookId: sel.openingHook.id,
    });
  }
  assert.equal(chosenClusters.size, 8);
});

test('Quality Gate rejects AI slop, fake B2B personas, low word counts, and duplicate titles', () => {
  const brief: SeoBrief = {
    pillarId: 'ota-economics',
    pillarName: 'Ekonomia portali',
    clusterId: 'b2b-ota-real-cost-math',
    category: 'Zarabianie na wynajmie',
    workingTitle: 'Kalkulacja prowizji portali rezerwacyjnych dla obiektów 5–20 pokoi',
    primaryKeyword: 'prowizja booking com',
    secondaryKeywords: ['rezerwacje bezpośrednie'],
    longTailQuestions: ['Ile wynosi prowizja Booking.com?'],
    searchIntent: 'informational',
    formatId: 'calculator',
    formatName: 'Modelowa kalkulacja finansowa',
    openingHookId: 'direct_number',
    targetAudience: 'Właściciele pensjonatów',
    uniqueAngle: 'Modelowa tabela marży netto',
    h2Outline: ['H2 1', 'H2 2', 'H2 3', 'H2 4'],
    concreteDetailsToInclude: ['Tabela PLN'],
    internalLinks: [],
    targetWordCount: 1300,
    differentiationNote: 'Nowy kąt',
  };

  const sloppyArticle: GenerateResult = {
    title: 'Jak Katarzyna z Zakopanego pokonała prowizje',
    description: 'Krótki opis',
    date: '2026-12-12',
    slug: 'katarzyna-zakopane',
    markdown_content:
      '# Zły H1\n\nListopad na Podhalu to czas, kiedy telefony milczą. W dzisiejszych czasach nie jest tajemnicą, że <div>slop</div>.',
    relatedSlugs: ['zmyslony-slug'],
  };

  const report = evaluateArticleQuality(
    sloppyArticle,
    brief,
    [{ slug: 'real-slug', title: 'Prawdziwy artykuł o cennikach' }],
    [],
    true
  );

  assert.equal(report.passed, false);
  assert.ok(report.hardFailures.some(f => f.includes('fikcyjną osobą')), 'Should reject fake persona title');
  assert.ok(report.hardFailures.some(f => f.includes('AI slopu')), 'Should reject AI slop phrases');
  assert.ok(report.hardFailures.some(f => f.includes('H1')), 'Should reject H1 in body');
  assert.ok(report.hardFailures.some(f => f.includes('surowy HTML')), 'Should reject raw HTML');
  assert.deepEqual(sloppyArticle.relatedSlugs, [], 'Should strip non-existent relatedSlugs');
});

test('buildFrontmatter always emits BOTH date + updatedAt and description + excerpt for B2B & B2C compatibility', () => {
  const article = sanitizeArticle(
    {
      title: 'Plan 3 dni w Pieninach: "spokojny" wariant',
      description: 'Praktyczny plan zwiedzania Pienin na 3 dni.\nBez tłumów.',
      metaDescription: 'Praktyczny plan zwiedzania Pienin na 3 dni bez tłumów.',
      excerpt: 'Krótki skrót planu na 3 dni.',
      date: '2026-12-12',
      updatedAt: '12 grudnia 2026',
      slug: 'Żółty szlak — Trzy Korony 2026!',
      category: 'Przewodnik po okolicy',
      relatedSlugs: ['valid-slug', 'fake-slug'],
      markdown_content: '## Dzień 1\n\nTreść artykułu bez H1.',
    },
    B2C_CLIENT,
    false,
    {
      isoDate: '2026-12-12',
      polishDate: '12 grudnia 2026',
      validRepoSlugs: new Set(['valid-slug']),
    }
  );

  const fm = buildFrontmatter(article);
  assert.match(fm, /^date: "2026-12-12"$/m, 'Must emit ISO date for B2C sorting');
  assert.match(fm, /^updatedAt: "12 grudnia 2026"$/m, 'Must emit updatedAt for B2B display');
  assert.match(fm, /^description: "Praktyczny plan zwiedzania Pienin na 3 dni\. Bez tłumów\."$/m, 'Must emit escaped single-line description');
  assert.match(fm, /^excerpt: "Krótki skrót planu na 3 dni\."$/m, 'Must emit excerpt');
  assert.match(fm, /^relatedSlugs: \["valid-slug"\]$/m, 'Must keep only validated real slugs');
  assert.equal(article.slug, 'zolty-szlak-trzy-korony-2026');

  // Round-trip frontmatter parsing
  const parsed = parseSimpleFrontmatter(`${fm}\n\n${article.markdown_content}`, 'fallback');
  assert.equal(parsed.date, '2026-12-12');
  assert.equal(parsed.slug, 'zolty-szlak-trzy-korony-2026');
  assert.equal(parsed.title, 'Plan 3 dni w Pieninach: "spokojny" wariant');
});

test('disambiguateSlug prevents GitHub HTTP 422 collisions', () => {
  const existing = new Set(['prowizja-booking', 'prowizja-booking-2026-12']);
  const unique = disambiguateSlug('prowizja-booking', existing, '2026-12-12');
  assert.equal(unique, 'prowizja-booking-2');
});

test('pickInternalLinkCandidates returns relevant real slugs from repo', () => {
  const repoPosts: PublishedPostSummary[] = [
    { slug: 'cennik-pensjonat-2026', title: 'Cennik na stronie pensjonatu i kalendarz dostępności', category: 'Zarabianie na wynajmie' },
    { slug: 'podatki-najem', title: 'Podatki od najmu krótkoterminowego ryczałt i VAT', category: 'Prawo i formalności' },
    { slug: 'strona-mobilna-audyt', title: 'Audyt mobilnej strony hotelu — jak poprawić rezerwacje z telefonu', category: 'Technologia' },
  ];
  const sel = selectNextTopic(B2B_CLIENT, true, [], repoPosts, new Date(2026, 11, 12));
  const links = pickInternalLinkCandidates(sel.cluster, sel.focusKeyword, repoPosts, '/blog', 3);
  assert.ok(links.length >= 1, 'Should suggest at least 1 real internal link');
  for (const l of links) {
    assert.ok(repoPosts.some(p => p.slug === l.slug), `Suggested slug ${l.slug} must exist in repo`);
    assert.ok(l.urlPath.startsWith('/blog/'));
  }
});

test('SerializedJobQueue recovers from job timeouts/errors without deadlocking and deduplicates clients', async () => {
  const executed: string[] = [];
  const queue = new SerializedJobQueue(
    async ({ client }) => {
      executed.push(client.clientId);
      if (client.clientId === 'hang-client') {
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      if (client.clientId === 'error-client') {
        throw new Error('Simulated failure');
      }
    },
    { cooldownMs: 5, jobTimeoutMs: 60 }
  );

  const hangClient = { ...B2B_CLIENT, clientId: 'hang-client' };
  const errClient = { ...B2B_CLIENT, clientId: 'error-client' };
  const okClient = { ...B2B_CLIENT, clientId: 'ok-client' };

  assert.equal(queue.enqueue(hangClient), true);
  assert.equal(queue.enqueue(hangClient), false, 'Duplicate enqueue must be rejected');
  assert.equal(queue.enqueue(errClient), true);
  assert.equal(queue.enqueue(okClient), true);

  await new Promise(resolve => setTimeout(resolve, 250));

  assert.deepEqual(executed, ['hang-client', 'error-client', 'ok-client']);
  assert.equal(queue.getSnapshot().isProcessing, false, 'Queue must unlock cleanly after timeout & errors');
});
