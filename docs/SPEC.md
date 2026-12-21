# PoE 2 Currency Exchange Flip Scanner — Technical Specification

Reference Video: *How To Make 20-100+ Divines Per Hour BEFORE Maps (PoE 2 1.0+)*

Status: design in progress. Sections marked **[OPEN]** are not yet decided.

---

## 1. Problem Statement & Core Goal

The strategy in the reference video turns in-game Gold into currency profit through the Path of Exile 2 Currency Exchange using two trading patterns:

- **Direct Spread Flipping**: Buying an item at a low ratio and reselling it at a higher ratio, in either direction (A→B or B→A).
- **Cross-Currency (Triangular) Flipping**: Buying an item using one currency and reselling it for another currency at a better net value — generalized here to true 3-currency cycles (A→B→C→A), not just a 2-hop proxy.

**Primary optimization metric:** Net profit relative to Gold spent — because Gold is the cost of executing a trade, "profit" without reference to Gold spent is not comparable across opportunities of different trade sizes. The metric is normalized as **profit per 100,000 Gold spent**, expressed in a currency the user can choose (see §5). The video's own benchmarks (10,000 / 3,000 / 1,000 Gold per 1 Divine of profit) are used only as the *default* badge thresholds — see §5, since these numbers drift within and between leagues and must be editable, not hardcoded.

### Critical API Limitation (must handle in design)

The poe.ninja API for PoE 2 does not expose live in-game buy/sell order books (bid/ask spreads). Grinding Gear Games provides Currency Exchange data in hourly chunks, so poe.ninja only returns a single aggregated hourly value (`primaryValue`), volume, and **one** top-volume pair rate per item (not a full pairwise liquidity matrix — confirmed against a live response, see §3.1).

**Implementation consequence:** the tool cannot read live "Competing Trades" directly, and cannot verify liquidity for an arbitrary currency pair — only for the one pair each item reports as its highest-volume counter-currency. The tool therefore acts as a **candidate scanner**, not an execution engine:

- Automatically finds items/pairs with high trade volume, cross-currency price gaps, or wide recent price swings.
- Ranks candidates by estimated Gold efficiency using a local gold-cost lookup table.
- Provides a fast in-game verification calculator so the user enters live buy/sell ratios from the game to compute exact Gold-per-profit before committing Gold to a trade.

---

## 2. Architecture (Free Hosting via GitHub)

Do not fetch poe.ninja directly from browser JavaScript on GitHub Pages — browser requests fail on CORS and violate poe.ninja's guidance to cache responses through a backend with a custom User-Agent.

**Static Pipeline via GitHub Actions + GitHub Pages (cost: $0):**

- **Scheduled Fetcher** (GitHub Actions): runs every 60 minutes (matching PoE 2's hourly data refresh). Fetches poe.ninja endpoints, computes currency-agnostic base metrics (not pre-baked rankings — see §4), and writes `public/data/opportunities.json`.
- **Static Deployment** (GitHub Pages): serves the frontend and the generated `opportunities.json`.
- **Client UI**: reads `./data/opportunities.json` locally with zero external API calls. All currency conversion, threshold comparison, sorting, and badge computation happens **client-side**, driven by the Settings panel (§5) — the fetcher's job is only to produce currency-agnostic raw numbers, since thresholds and the display currency are user-configurable at view time, not bake time.

---

## 3. Data Sources & Exact API Endpoints

### Step A: Discover Active League

Do not hardcode "Standard" — PoE 2 economy data is effectively dead there (confirmed live, see §3.1). Fetch active leagues first and select index 0 (current challenge league).

```
GET https://poe.ninja/poe2/api/economy/leagues
Returns: [{ "id": "string", "name": "string" }, ...]
```

### Step B: Fetch Exchange Overviews

```
GET https://poe.ninja/poe2/api/economy/exchange/current/overview?league={league}&type={type}
```

Supported `type` values: `Currency`, `Fragments`, `Abyss`, `UncutGems`, `LineageSupportGems`, `Essences`, `SoulCores`, `Idols`, `Runes`, `Ritual`, `Expedition`, `Delirium`, `Breach`, `Verisium`.

**Required Request Header:** descriptive `User-Agent` (e.g. `poe2-flip-scanner/1.0 (contact: github-username)`). Respect HTTP caching (ETag / If-None-Match); do not poll faster than once every 15–60 minutes.

#### 3.1 Verified Live Response Shape (checked against a real request, Standard league)

This matches the spec's own guardrail to verify shape before finalizing math. **Caveat:** Standard league has almost no active trading in PoE 2, so the *numbers* below are noise — only the *shape* is meaningful. Re-verify against the actual active challenge league once one exists.

```json
// Top-level: { core, items, lines }

// core
{
  "primary": "divine",      // NOT always chaos/exalted — never hardcode this
  "secondary": "chaos",
  "rates": { "exalted": 1393, "chaos": 4.74 },   // currencyId -> rate vs core.primary
  "items": [ { "id": "divine", "name": "Divine Orb", "image": "...", "category": "Currency", "detailsId": "divine-orb" }, ... ]
  // core.items appears to hold metadata only for the anchor/core currencies, not every tradeable item
}

// a `lines[]` entry
{
  "id": "alch",
  "primaryValue": 0.004351,
  "volumePrimaryValue": 8.20,
  "maxVolumeCurrency": "chaos",
  "maxVolumeRate": 48.50,
  "sparkline": { "totalChange": -58.76, "data": [15.67, 33.33, 33.33, 33.33, -34.18, -53.11, -58.76] }
}
```

Confirmed / corrected assumptions from the original spec:
- `sparkline` is `{ totalChange, data: [...] }`, not a bare array — spec's `sparkline.data` references were already correct.
- **`core.primary` varies by league state** (seen as `"divine"` here) — must always be read dynamically, never assumed to be chaos or exalted.
- **Each `lines[]` entry carries exactly one `maxVolumeCurrency`/`maxVolumeRate` pair** — there is no full pairwise liquidity matrix. This directly constrains triangular arbitrage detection — see §4.3.
- There is a top-level `items[]` array distinct from `core.items[]` — likely the full name/icon metadata for every line, needed to join `lines[].id` to a display name. **[OPEN]** — confirm this join at implementation time against a live active-league response.
- `maxVolumeRate` direction (currency-per-item vs. item-per-currency) still needs confirmation against an **active** league's data before finalizing the cross-gap math — the original spec's guardrail on this stands.

### Step C: Automated Gold Cost Sync via PoE2DB (No Manual Entry)

poe.ninja does not expose gold fees. PoE2DB's Currency Exchange page publishes gold fee per unit received for every tradable item.

- **Sync script:** `scripts/sync_gold_costs.mjs` fetches `https://poe2db.tw/Currency_Exchange`, parses item rows into `data/gold_costs.json` (keyed by normalized lowercase item name + internal ID), and commits the result.
- **Cadence:** weekly or on patch days — gold fees only change on game patches, not hourly.
- **Validation guard:** before overwriting `data/gold_costs.json`, sanity-check the parse (e.g. assert a known set of currencies — Chaos, Divine, Exalted — are present and the item count is within a reasonable range of the last successful sync). If the check fails, keep the previous file and log a warning rather than silently committing a partial/broken parse.
- **Join:** match poe.ninja's item name (normalized) against `data/gold_costs.json` keys. Keep a fallback default and log unmatched items so new league items are caught quickly.
- **Re-verification risk [OPEN]:** the exact gold-fee *rule* ("fee is based on quantity received") is itself a game-mechanic assumption from the reference video, not a documented API contract. GGG has changed Currency Exchange fee mechanics across patches before. Re-verify this rule in-game whenever gold-per-profit numbers look implausible, and definitely re-check after any patch.
- **Reference:** `Ifan24/poe2-market-arbitrage-desk` (MIT) demonstrates enriching PoE 2 market snapshots with PoE2DB currency metadata.

---

## 4. Calculation Logic

All of this lives in the fetcher script (`scripts/fetch_and_score.mjs`), except where noted as client-side.

### 4.1 Liquidity Filter

The fetcher writes every line it receives into `opportunities.json` — it does not permanently drop anything by volume, since the floor itself is a Settings value (§5.2) that must be adjustable client-side, after the data is already on the page, with no refetch.

Client-side, before a line/leg is allowed into the results table:

- Drop it if `volumePrimaryValue` (converted to Divine-equivalent via `core.rates`) is below the current Settings volume floor.
- **Exception:** an item on the Community Watchlist (§5.3) always passes this filter regardless of its reported volume — see §5.3 for why.

### 4.2 Base Profit Computation (currency-agnostic)

This resolves the earlier ambiguity in "Gold per 1 Divine profit": profit is computed first in the league's `core.primary` unit from the raw trade quantities, then converted to whatever currency the user wants to view it in.

```
netProfitInPrimary = (amount of currency ultimately held, in primary-equivalent)
                    - (amount of currency initially spent, in primary-equivalent)

totalGoldCost = buyOrderGold + sellOrderGold
  buyOrderGold  = quantityOfTargetItemBought   * goldFee(targetItem)
  sellOrderGold = quantityOfCurrencyReceived   * goldFee(sellCurrency)
```

**Worked examples (from the reference video, used as regression test fixtures):**

- Buy 1 Fracturing Orb for 19 Chaos, sell it for 7 Divine Orbs.
  `buyOrderGold = 1 * 1000 = 1000`, `sellOrderGold = 7 * 800 = 5600`, `totalGoldCost = 6600`.
- Buy 3 Divine Orbs for 10 Chaos, resell for 21 Chaos.
  `buyOrderGold = 3 * 800 = 2400`, `sellOrderGold = 21 * 160 = 3360`, `totalGoldCost = 5760`.
  `netProfitInPrimary` (if primary = chaos) = `21 - 10 = 11` chaos.

To convert profit (or any value) into an arbitrary currency `X`:

```
valueInX = valueInPrimary / core.rates[X]      // direction TBD per §3.1, verify against live data
```

### 4.3 Direct Flip Candidates (both directions)

For every liquid line, generate **two** candidate rows from the same observed rate:
- A→B: buy the item with its `maxVolumeCurrency`, resell for more of that same currency (spread flip).
- B→A: the mirrored direction, where applicable.

Both directions get independently scored (§4.5/§4.6) since Gold fees aren't symmetric (buy-side and sell-side fees depend on *which* item/currency is received, not a flat percentage).

### 4.4 Cross-Currency / Triangular Candidates — constrained by available liquidity data

**Important constraint found by inspecting the live API (§3.1):** poe.ninja gives one volume-backed pair per item, not a full pairwise matrix. This means a 3-currency cycle (A→B→C→A) can only be **volume-verified** when each consecutive leg happens to be a reported `maxVolumeCurrency` relationship for one of the items involved.

Practical consequence: build the candidate graph using only edges where `lines[i].maxVolumeCurrency` reports the counter-currency (these are the only edges with a liquidity figure attached). Cross rates derived purely from `core.rates` (currency vs. primary) are **not** volume-verified and must not be used to claim a liquid 3-cycle exists — they can only be shown as a lower-confidence "implied gap," never backed by the volume floor. In practice, real volume-verified cycles will mostly route through the handful of hub currencies (Chaos / Divine / Exalted) that most items pair against — this is expected, not a bug.

```
For each candidate cycle A -> B -> C -> A found via maxVolumeCurrency edges:
  Require every leg's volumePrimaryValue >= current volume floor (Settings, §5.2)
  netProfitInPrimary = value held after 3 legs - value initially spent (in primary units)
  totalGoldCost = sum of buyOrderGold/sellOrderGold across all 3 legs
```

### 4.5 Volatility / Spread Opportunity Score

From `sparkline.data` (ignoring nulls): `volatilityPct = (max - min) / avg * 100`. Combine with volume and cross-gap into a `flipScore` used only as one of several sort options — not the primary ranking (see §6).

### 4.6 Efficiency Metrics (client-side, currency-selectable — see §5)

```
netProfitInCurrency   = netProfitInPrimary / core.rates[selectedCurrency]
profitPer100kGold     = (netProfitInCurrency / totalGoldCost) * 100000
profitInCurrency      = netProfitInCurrency        // raw payout for the detected trade size
```

`profitPer100kGold` is the primary sortable/comparable efficiency metric — it's what "order by net profit in selected currency" actually sorts on, since it's comparable across opportunities regardless of trade size. `profitInCurrency` is shown alongside it as the raw magnitude, for context.

---

## 5. Settings Panel (client-side, fully dynamic — no refetch on change)

Everything below recomputes instantly from the currency-agnostic base data in `opportunities.json`.

### 5.1 Currency Selector

- Dropdown populated **dynamically** from the active league's `core.rates` keys (plus `core.primary` itself) — never a hardcoded currency list, since GGG adds/removes a small number of currencies most leagues. Maintainability of this list is not a concern; correctness per-league is.
- Default: **Divine**.

### 5.2 Editable Thresholds

- **Badge thresholds** (Optimal / Viable / Skip cutoffs for `profitPer100kGold`, equivalently Gold-per-1-unit-profit): default to the video's values (≤3,000 / ≤10,000 / above = Skip) **denominated in Divine**, stored as editable numeric Settings inputs — not constants in code. The economy shifts within a league and drastically between leagues, so these must be user-tunable.
- **Re-derivation on currency change:** when the user switches the currency selector away from Divine, the stored Divine-denominated thresholds are converted into the selected currency via the live `core.rates`, so badge colors stay meaningful (e.g. a 3,000 Gold/Divine "Optimal" cutoff becomes however many Gold per 1 Chaos that equates to, right now — not a reused raw number, which would be meaningless since currencies differ by orders of magnitude).
- **Volume floor** (§4.1/§4.4): editable Settings value, applied uniformly to every row and every leg of every cycle shown in the results table — anything below the floor simply never renders, rather than being shown greyed out. Items on the Community Watchlist (§5.3) are the one exception to this floor.
- **Gold/Hour input:** user-editable, defaults to 200,000 — used only for the "Estimated Divines/Hour" figure in the manual calculator (§6.3), unrelated to the floors above.

### 5.3 Community Watchlist (items, not flips)

A user-editable list of **specific items** (not flip directions, not currency pairs) that always bypass the volume floor (§4.1) when matching a line/leg in the results table — because outside community knowledge (e.g. flipping guides) says an item is worth trading even when poe.ninja's hourly-aggregated volume figure makes it look illiquid. This directly addresses the gap noted in §8: Omens, Runes, Essences and gems are low-volume by nature, and the scanner's liquidity filter would otherwise hide them from the table entirely.

- **Matching:** watchlist entries are matched against the same normalized item name used for the gold-cost join (§3 Step C), so one naming scheme covers both.
- **Scope:** the bypass only removes the volume gate — a watchlisted item still has to clear whatever profitability thresholds are active (§5.2); it's not a ranking boost, just an exemption from being silently dropped for low reported volume.
- **Persistence:** since this tool has no backend, the list lives in browser storage alongside the rest of the Settings panel — single-user, no sync needed. Add/remove items directly in the Settings UI.
- **Default seed list** (populated on first load; user can edit or clear it):
  - Ancient Collarbone (Abyss category)
  - Essence of Hysteria
  - Essence of Horror
  - Level 20 Spirit Gems (UncutGems category — level 20 specifically; other gem levels are not watchlisted by default)
- Watchlisted items are visually marked in the results table (e.g. a star/pin icon) so it's clear they're shown despite failing the normal volume check — this keeps the exemption transparent rather than silently relaxing the filter.

### 5.4 Intro Currency Limit (starting-capital cap)

A profitable-on-paper flip is useless if the player can't afford the first leg — e.g. Hinekora's Lock and Mirror of Kalandra both look attractive by `profitPer100kGold`, but entering either costs thousands of Divine, far out of reach for someone starting with (for example) 100 Divine. **Confirmed on live data** via the POC (`scripts/poc/`): both were correctly excluded once this cap was applied, at entry costs of ~8,339 and ~12,400 Divine respectively.

- **Setting:** a single editable number, **denominated in the same currency as the Currency Selector (§5.1)** — i.e. it follows whichever currency the user has picked as their main/preferred currency, not a separate selector. Default: 100.
- **What counts as "entry cost":** the cost of the *first leg only* of a candidate flip (the leg that acquires 1 unit of the item), converted into the main currency — not the total capital cycled through both legs, since that's what the player needs in hand *before* starting.
- **Scope:** this is a hard exclusion, not a visual flag — a candidate whose entry cost exceeds the limit is dropped from the results table entirely, the same way the volume floor (§5.2) drops illiquid rows. It is **not** exempted by the Community Watchlist (§5.3) — affordability and liquidity are orthogonal; an item can be both well-known-good and too expensive to start.
- **No limit:** setting this to empty/unlimited disables the cap (useful for browsing what's theoretically available regardless of bankroll).

---

## 6. Repository Structure & Frontend Requirements

```
poe2-flip-scanner/
├── .github/
│   └── workflows/
│       ├── update-data.yml       # Cron job (every 60 mins) -> fetch, score, deploy
│       └── sync-gold-costs.yml   # Weekly / manual workflow -> sync PoE2DB gold fees
├── data/
│   └── gold_costs.json           # Auto-generated item -> gold fee map (via PoE2DB)
├── scripts/
│   ├── fetch_and_score.mjs       # Fetches poe.ninja API, computes currency-agnostic metrics
│   └── sync_gold_costs.mjs       # Syncs gold fee lookup table from PoE2DB
├── public/
│   └── data/
│       └── opportunities.json    # Generated output consumed by the static UI
├── src/                          # Static web app
│   ├── index.html
│   ├── app.js
│   └── style.css
├── docs/
│   └── SPEC.md                   # This document
└── package.json
```

### 6.1 Header Bar

Active league name, last-updated UTC timestamp **with a visible staleness warning** if the data is older than ~2 scheduled runs (covers silent fetcher failures — the fetcher preserves the last good file on error per §8, so the UI must surface *how old* "last good" is), and current rate for the selected currency vs. primary.

### 6.2 Results Table — two sections, not one flat list

1. **Direct Flips** — one row per direction (A→B and B→A) per liquid item, built straight from `lines[]`. Items on the Community Watchlist (§5.3) are included here even if below the volume floor, marked distinctly.
2. **3-Currency Arbitrage** — cycles built only from volume-verified `maxVolumeCurrency` edges (§4.4); every leg must individually clear the volume floor or the whole cycle is dropped (the Watchlist exception applies per-leg too).

Shared controls across both sections:
- Category filter, item search, Settings-driven volume floor (§5.2), Community Watchlist editor (§5.3).
- Sort by: Flip Score, Cross-Gap %, Volatility %, Volume, or **Net Profit per 100k Gold (selected currency)** — the last one is the new default sort, per §4.6.
- Columns: Item/cycle path (icon + name), Category, Value (primary & selected currency), Paired/leg currencies, Cross-Gap % (direct flips) or per-leg gap (cycles), Volatility %, Hourly Volume (min across legs for cycles), Profit per 100k Gold, Profit in [currency], badge, sparkline.

### 6.3 Live In-Game Flip Calculator (Drawer/Modal)

Unchanged from the original design: clicking any row opens a calculator pre-filled with that row's gold costs. User enters live in-game Buy Ratio, Sell Ratio, Buy Gold Cost, Sell Gold Cost. Outputs Net Profit (selected currency), Total Gold Spent, Profit per 100k Gold, and Estimated [Currency]/Hour from the Gold/Hour Settings input (§5.2).

---

## 7. Guardrails for the Coding AI

- **Verify live JSON shape against an active challenge league** before finalizing `maxVolumeRate` direction and the `core.items` vs. top-level `items` join — §3.1 only checked a dead (Standard) league.
- **Respect rate limits:** 500ms–1000ms delay between category requests in the GitHub Action. Never scrape poe.ninja HTML pages or internal `/builds` endpoints.
- **No game automation:** strictly an external market calculator/dashboard — no macros, screen readers, or game-client automation.
- **Error handling:** if poe.ninja returns non-200 during a scheduled run, keep the previous `opportunities.json` intact rather than overwriting with empty/partial data, and surface the resulting staleness in the UI (§6.1) rather than failing silently.
- **PoE2DB scraping etiquette:** fetch `https://poe2db.tw/Currency_Exchange` only weekly/manually, never hourly, never crawl individual item pages. Preserve the previous `gold_costs.json` if the fetch fails or the HTML structure changes, and validate the parse before committing (§3's validation guard).
- **Thresholds and volume floors are data, not code** — they live in Settings/config, editable at runtime, never hardcoded constants, since both drift per league.
- **Triangular arbitrage must not claim liquidity it can't prove** — only show 3-cycles backed by actual `maxVolumeCurrency` edges meeting the volume floor; never synthesize a cycle purely from `core.rates` cross-multiplication and present it as liquid.
- **Test the calculation layer**: the two worked examples in §4.2 should exist as regression test fixtures for `totalGoldCost`/`netProfitInPrimary`, since this is the entire value proposition of the tool.

---

## 8. Known Limitations / Open Questions

- **[OPEN]** MVP scope vs. full spec: this is a sizeable build (two GH Action pipelines, a scraper, a settings-driven dashboard with two result sections). Decide whether to ship a thin slice first (Currency category only, direct flips only, flat JSON + calculator) before adding triangular arbitrage and the full Settings panel.
- **[OPEN]** `maxVolumeRate` direction and the `core.items`/top-level-`items` join need confirmation against a live **active** league, not the dead Standard league checked in §3.1.
- **[OPEN]** Gold fee mechanics are a video-sourced assumption, not an API contract — re-verify in-game before trusting any Gold-per-profit number, and again after every game patch.
- **By design, not a bug:** candidates are up to an hour stale and visible to every other tool scanning the same data — this tool produces a shortlist for manual verification (§6.3), never a guaranteed-fill execution signal.
- **By design, not a bug:** volume-verified triangular arbitrage will skew toward cycles through hub currencies (Chaos/Divine/Exalted) because that's where the API's liquidity evidence actually exists.
