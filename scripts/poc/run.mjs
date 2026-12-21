import { mkdirSync, writeFileSync } from 'node:fs';
import { getActiveLeague, getAllOverviews, CATEGORIES } from './fetchPoeNinja.mjs';
import { fetchGoldCosts } from './fetchGoldCosts.mjs';
import { findFlips } from './findFlips.mjs';

// Default watchlist seed, per the Community Watchlist feature in docs/SPEC.md §5.3.
// (Level 20 Spirit Gems isn't a single item name — it needs a per-gem name match,
// not added here yet.)
const DEFAULT_WATCHLIST = ['Ancient Collarbone', 'Essence of Hysteria', 'Essence of Horror'];

async function main() {
  const leaguePreference = process.env.POE2_LEAGUE || null;
  const volumeFloorDivine = Number(process.env.POE2_VOLUME_FLOOR ?? 1);
  const mainCurrencyId = process.env.POE2_MAIN_CURRENCY || 'divine';
  // "Intro currency limit" per docs/SPEC.md §5.4 — candidates that cost more
  // than this (in the main currency) to even start are excluded, since a
  // flip that's profitable on paper is useless to someone who can't afford
  // the first leg (e.g. Hinekora's Lock vs. a 100-Divine starting bankroll).
  const introLimitRaw = process.env.POE2_INTRO_CURRENCY_LIMIT;
  const introCurrencyLimit = introLimitRaw === undefined ? 100 : introLimitRaw === '' ? Infinity : Number(introLimitRaw);
  // Floor on entry cost so tiny-value items don't dominate the volatility
  // ranking with noisy % swings (see findFlips.mjs minEntryCostMain doc).
  const minEntryCostMain = Number(process.env.POE2_MIN_ENTRY_COST ?? 0.1);

  console.log('[1/3] Fetching league list from poe.ninja...');
  const league = await getActiveLeague(leaguePreference);
  console.log(`      Using league: ${league.id}`);

  console.log(`[1/3] Fetching all ${CATEGORIES.length} category overviews (Currency, Omens/Ritual, Abyss, Essences, ...)...`);
  const categoryOverviews = await getAllOverviews(league.id, CATEGORIES);
  const currencyOverview = categoryOverviews.find((c) => c.category === 'Currency').overview;
  const totalLines = categoryOverviews.reduce((sum, c) => sum + c.overview.lines.length, 0);
  console.log(
    `      Got ${totalLines} lines across ${categoryOverviews.length} categories. ` +
      `core.primary=${currencyOverview.core.primary}, core.secondary=${currencyOverview.core.secondary}`,
  );
  for (const { category, overview: catOverview } of categoryOverviews) {
    console.log(`        - ${category}: ${catOverview.lines.length} lines`);
  }

  console.log('[2/3] Fetching gold costs from PoE2DB...');
  const goldCosts = await fetchGoldCosts();
  console.log(`      Parsed ${goldCosts.rawCount} gold-fee entries.`);

  console.log('[3/3] Scanning for flips across all categories against the anchor currencies...');
  const { results, unmatched, primaryName, mainCurrencyName, excludedForBudget, excludedAsNoise } = findFlips({
    categoryOverviews,
    goldCosts,
    volumeFloorDivine,
    watchlistNames: DEFAULT_WATCHLIST,
    mainCurrencyId,
    introCurrencyLimit,
    minEntryCostMain,
  });

  console.log(`\nPrimary currency this league: ${primaryName}`);
  console.log(`Main preferred currency (floor, budget): ${mainCurrencyName}`);
  console.log(
    `Intro currency limit: ${Number.isFinite(introCurrencyLimit) ? `${introCurrencyLimit} ${mainCurrencyName}` : 'none'} ` +
      `(${excludedForBudget} candidate${excludedForBudget === 1 ? '' : 's'} excluded for exceeding it)`,
  );
  console.log(`Candidate flip legs found (volume floor = ${volumeFloorDivine} ${mainCurrencyName}-equivalent): ${results.length}`);
  console.log(
    `Excluded as noise (entry cost below ${minEntryCostMain} ${mainCurrencyName}): ${excludedAsNoise}`,
  );

  if (unmatched.length > 0) {
    console.log(`\n${unmatched.length} lines skipped:`);
    for (const u of unmatched.slice(0, 25)) {
      console.log(`  - ${u.name ?? u.id}: ${u.reason}`);
    }
    if (unmatched.length > 25) console.log(`  ... and ${unmatched.length - 25} more`);
  }

  console.log('\nTop candidates by recent volatility (flipScore) — shortlist to verify live in-game, not guaranteed profit:\n');
  const top = results.slice(0, 20);
  if (top.length === 0) {
    console.log('  (none — try lowering POE2_VOLUME_FLOOR, or run against an active challenge league once one exists)');
  }
  for (const r of top) {
    const entryCost = r.entryCostInMainCurrency !== null ? r.entryCostInMainCurrency.toFixed(2) : 'n/a';
    const change = r.recentChangePct !== null ? `${r.recentChangePct > 0 ? '+' : ''}${r.recentChangePct.toFixed(1)}%` : 'n/a';
    console.log(
      `  (${r.category.padEnd(12)}) ${r.direction.padEnd(42)} ` +
        `flipScore=${(r.flipScore ?? 0).toFixed(1).padStart(7)}  ` +
        `recentChange=${change.padStart(8)}  ` +
        `entry cost=${entryCost.padStart(8)} ${mainCurrencyName}  ` +
        `vol=${(r.volumeInMainCurrency ?? 0).toFixed(2)}${r.watchlisted ? '  (watchlisted)' : ''}`,
    );
  }

  mkdirSync('data', { recursive: true });
  writeFileSync('data/gold_costs.json', JSON.stringify(goldCosts.costsByName, null, 2));

  mkdirSync('public/data', { recursive: true });
  writeFileSync(
    'public/data/opportunities.poc.json',
    JSON.stringify(
      {
        league: league.id,
        primaryCurrency: primaryName,
        mainCurrency: mainCurrencyName,
        categoriesFetched: categoryOverviews.map((c) => c.category),
        fetchedAt: new Date().toISOString(),
        volumeFloorDivine,
        introCurrencyLimit: Number.isFinite(introCurrencyLimit) ? introCurrencyLimit : null,
        excludedForBudget,
        results,
        unmatchedCount: unmatched.length,
        unmatched,
      },
      null,
      2,
    ),
  );

  console.log('\nWrote data/gold_costs.json');
  console.log('Wrote public/data/opportunities.poc.json');
}

main().catch((err) => {
  console.error('\nPOC failed:', err.message);
  process.exit(1);
});
