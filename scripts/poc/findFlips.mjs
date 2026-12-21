import { normalizeName } from './fetchGoldCosts.mjs';

/**
 * Empirically verified against a live poe.ninja response (Standard league,
 * 2026-12-10): `core.rates[X]` = how many units of X equal 1 unit of
 * core.primary, and a line's `maxVolumeRate` (paired with
 * `maxVolumeCurrency`) uses the *same* convention — units of the item per
 * 1 unit of the paired currency. This resolves the direction ambiguity the
 * spec flagged as needing live-data verification.
 *
 * Cross-check used: for "alch" (primaryValue 0.004351, maxVolumeCurrency
 * "chaos", maxVolumeRate 48.5) against core.rates.chaos = 4.74:
 *   1 / (48.5 * 4.74) = 0.004350 ~= primaryValue. Confirmed.
 */
function rateVsPrimary(currencyId, core) {
  if (currencyId === core.primary) return 1; // core.rates never lists the primary itself
  return core.rates[currencyId] ?? null;
}

function impliedPrimaryValue(line, core) {
  const pairRate = rateVsPrimary(line.maxVolumeCurrency, core);
  if (!pairRate) return null;
  return 1 / (line.maxVolumeRate * pairRate);
}

function convertFromPrimary(amountInPrimary, targetCurrencyId, core) {
  if (amountInPrimary === null) return null;
  if (targetCurrencyId === core.primary) return amountInPrimary;
  const rate = core.rates[targetCurrencyId];
  if (!rate) return null; // target currency isn't quoted against primary right now
  // rate = units of targetCurrencyId per 1 unit of core.primary (see rateVsPrimary above),
  // so converting a primary-denominated amount into that currency multiplies by it.
  return amountInPrimary * rate;
}

/**
 * The same-instant cross-check (primaryValue vs. implied-via-pair) is
 * almost always ~0 — both numbers describe the same item in the same
 * hourly snapshot, so they rarely disagree. The only real signal poe.ninja
 * exposes for "this item's price just moved" is `sparkline.data`: a recent
 * history of % price change (see docs/SPEC.md §3.1 example). Per spec §4.5,
 * volatility = spread of that history. `data` is already in percent-change
 * units, so the spread is just max-min (dividing by an average that can be
 * ~0 or negative, as the literal §4.5 formula says, isn't safe here).
 */
function volatilityFromSparkline(sparkline) {
  if (!sparkline || !Array.isArray(sparkline.data)) return null;
  const vals = sparkline.data.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length < 2) return null;
  return {
    volatilityPts: Math.max(...vals) - Math.min(...vals),
    totalChangePct: sparkline.totalChange ?? null,
  };
}

// The only currencies a flip is allowed to pair against. Anything whose
// single reported best-volume pair (poe.ninja gives exactly one per item —
// see docs/SPEC.md §3.1) isn't one of these five is dropped rather than
// kept against an arbitrary/unreliable counter-currency. IDs confirmed
// live against the Currency category overview.
export const ANCHOR_CURRENCY_IDS = new Set([
  'exalted', // Exalted Orb
  'greater-exalted-orb', // Greater Exalted Orb
  'chaos', // Chaos Orb
  'greater-chaos-orb', // Greater Chaos Orb
  'divine', // Divine Orb
]);

/**
 * Finds candidate 2-leg flips of the form:
 *   Y -> X -> primary   (buy item X paying currency Y, resell X for primary)
 *   primary -> X -> Y   (mirrored direction)
 * for every item X across every category overview passed in (Currency,
 * Omens/Ritual, Abyss, Essences, etc. — see fetchPoeNinja.mjs CATEGORIES),
 * using the gold-fee rule from the reference video (fee is charged on
 * whatever is RECEIVED in each order). Only legs paired against one of the
 * ANCHOR_CURRENCY_IDS are considered.
 */
export function findFlips({
  categoryOverviews,
  goldCosts,
  volumeFloorDivine = 1,
  watchlistNames = [],
  // "Main preferred currency" from Settings §5.1 — the volume floor and the
  // intro currency limit are denominated in this.
  mainCurrencyId = 'divine',
  // Entry-capital cap: candidates that cost more than this (in mainCurrencyId
  // units) to even start are excluded — a flip isn't useful to someone with
  // a small bankroll just because it's profitable on paper. Infinity = no cap.
  introCurrencyLimit = Infinity,
  // Floor on entry cost (in mainCurrencyId units) — below this, a % price
  // swing is usually just noise from a tiny absolute move, not a real
  // opportunity (e.g. an item worth 0.001 Divine "swinging" 14,000%).
  minEntryCostMain = 0.1,
}) {
  // Rates/primary are league-wide, not category-specific, so the Currency
  // category's `core` is the canonical one. Item metadata and lines are
  // merged across every fetched category so a flip can be found between
  // the anchor currencies and an item from any category (Omens, Abyss, etc).
  const currencyEntry = categoryOverviews.find((c) => c.category === 'Currency');
  if (!currencyEntry) {
    throw new Error('findFlips requires a Currency category overview (needed for core.rates/core.primary)');
  }
  const { core } = currencyEntry.overview;

  const idToMeta = new Map();
  const linesWithCategory = [];
  for (const { category, overview: catOverview } of categoryOverviews) {
    for (const it of catOverview.items) idToMeta.set(it.id, it);
    for (const line of catOverview.lines) linesWithCategory.push({ line, category });
  }
  for (const it of core.items) idToMeta.set(it.id, it);

  const primaryMeta = idToMeta.get(core.primary);
  const primaryName = primaryMeta ? primaryMeta.name : core.primary;
  const goldFeePrimary = goldCosts.costsByName[normalizeName(primaryName)];

  const mainCurrencyMeta = idToMeta.get(mainCurrencyId);
  const mainCurrencyName = mainCurrencyMeta ? mainCurrencyMeta.name : mainCurrencyId;

  const watchlist = new Set(watchlistNames.map(normalizeName));

  const results = [];
  const unmatched = [];
  let excludedForBudget = 0;
  let excludedAsNoise = 0;

  for (const { line, category } of linesWithCategory) {
    if (line.id === core.primary) {
      continue; // flipping the primary currency into itself is meaningless
    }

    const meta = idToMeta.get(line.id);
    if (!meta) {
      unmatched.push({ id: line.id, category, reason: 'no item metadata in this response' });
      continue;
    }
    const name = meta.name;
    const normalizedName = normalizeName(name);

    if (!line.maxVolumeCurrency || !line.maxVolumeRate) {
      unmatched.push({ id: line.id, name, category, reason: 'no observed trading pair' });
      continue;
    }

    if (!ANCHOR_CURRENCY_IDS.has(line.maxVolumeCurrency)) {
      unmatched.push({
        id: line.id,
        name,
        category,
        reason: `best-volume pair (${line.maxVolumeCurrency}) is not one of the anchor currencies`,
      });
      continue;
    }

    const volumeInMain = convertFromPrimary(line.volumePrimaryValue, mainCurrencyId, core);
    const isWatchlisted = watchlist.has(normalizedName);
    if (!isWatchlisted && volumeInMain !== null && volumeInMain < volumeFloorDivine) {
      continue; // below liquidity floor, and not exempted by the watchlist
    }

    const goldFeeX = goldCosts.costsByName[normalizedName];
    if (goldFeeX === undefined) {
      unmatched.push({ id: line.id, name, category, reason: 'no PoE2DB gold-fee match' });
      continue;
    }
    if (goldFeePrimary === undefined) {
      unmatched.push({ id: line.id, name, category, reason: `no gold-fee match for primary currency (${primaryName})` });
      continue;
    }

    const yId = line.maxVolumeCurrency;
    const yMeta = idToMeta.get(yId);
    const yName = yMeta ? yMeta.name : yId;
    const goldFeeY = goldCosts.costsByName[normalizeName(yName)];

    const implied = impliedPrimaryValue(line, core);
    if (implied === null) {
      unmatched.push({ id: line.id, name, category, reason: `no rate for pair currency ${yId}` });
      continue;
    }

    const primaryValue = line.primaryValue;
    const crossGapPct = ((implied - primaryValue) / primaryValue) * 100;
    const volStats = volatilityFromSparkline(line.sparkline);
    // Volatility is the ranking signal now (see function doc above) — items
    // are kept regardless of which way the tiny same-instant gap points, so
    // a real recent swing isn't hidden just because the gap sign is noise.
    // Weighted by volume (log-scaled) so a real swing on a liquid item
    // outranks the same % swing on a barely-traded one.
    const flipScore = volStats ? volStats.volatilityPts * Math.log10((volumeInMain ?? 0) + 10) : 0;

    const candidates = [];

    // Direction 1: buy X with Y, resell X for `primary`.
    // Entry cost = cost of the first leg (acquiring 1 X by paying Y) = `implied`.
    const netProfitDir1 = primaryValue - implied; // in core.primary units
    const goldCostDir1 = goldFeeX * 1 + goldFeePrimary * primaryValue;
    candidates.push({
      direction: `${yName} -> ${name} -> ${primaryName}`,
      netProfitInPrimary: netProfitDir1,
      totalGoldCost: goldCostDir1,
      entryCostInPrimary: implied,
    });

    // Direction 2 (mirror): buy X with `primary`, resell X for Y.
    // Entry cost = cost of the first leg (acquiring 1 X by paying primary) = `primaryValue`.
    const netProfitDir2 = implied - primaryValue;
    if (goldFeeY !== undefined) {
      const goldCostDir2 = goldFeeX * 1 + goldFeeY * line.maxVolumeRate;
      candidates.push({
        direction: `${primaryName} -> ${name} -> ${yName}`,
        netProfitInPrimary: netProfitDir2,
        totalGoldCost: goldCostDir2,
        entryCostInPrimary: primaryValue,
      });
    }

    // Evaluate both mirrored directions, then keep only the cheaper-to-enter
    // one as a single row — the two directions are the same volatility
    // signal on the same item, just labeled differently, so showing both
    // was pure duplication.
    let best = null;
    for (const c of candidates) {
      const netProfitInMain = convertFromPrimary(c.netProfitInPrimary, mainCurrencyId, core);
      const goldPerMainProfit = netProfitInMain ? c.totalGoldCost / netProfitInMain : null;
      const profitPer100kGold = (c.netProfitInPrimary / c.totalGoldCost) * 100000; // in core.primary units
      const entryCostInMain = convertFromPrimary(c.entryCostInPrimary, mainCurrencyId, core);

      if (entryCostInMain !== null && entryCostInMain > introCurrencyLimit) {
        excludedForBudget++;
        continue; // can't afford to even start this flip at the configured budget
      }
      if (entryCostInMain !== null && entryCostInMain < minEntryCostMain) {
        excludedAsNoise++;
        continue; // too cheap — % swing here is noise, not a real opportunity
      }

      const candidateResult = { ...c, netProfitInMain, goldPerMainProfit, profitPer100kGold, entryCostInMain };
      if (!best || (candidateResult.entryCostInMain ?? Infinity) < (best.entryCostInMain ?? Infinity)) {
        best = candidateResult;
      }
    }
    if (!best) continue;

    results.push({
      item: name,
      category,
      pairCurrency: yName,
      direction: best.direction,
      primaryValue,
      impliedPrimaryValue: implied,
      crossGapPct,
      volumeInMainCurrency: volumeInMain,
      entryCostInMainCurrency: best.entryCostInMain,
      watchlisted: isWatchlisted,
      netProfitInPrimary: best.netProfitInPrimary,
      totalGoldCost: best.totalGoldCost,
      goldPerMainCurrencyProfit: best.goldPerMainProfit,
      profitPer100kGold: best.profitPer100kGold,
      volatilityPts: volStats ? volStats.volatilityPts : null,
      recentChangePct: volStats ? volStats.totalChangePct : null,
      flipScore,
    });
  }

  // Primary ranking is now recent volatility, not profitPer100kGold — see
  // volatilityFromSparkline's doc comment for why the latter is ~always 0.
  results.sort((a, b) => b.flipScore - a.flipScore);
  return { results, unmatched, primaryName, mainCurrencyName, excludedForBudget, excludedAsNoise };
}
