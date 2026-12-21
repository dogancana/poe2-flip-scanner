const USER_AGENT = 'poe2-flip-scanner-poc/0.1 (contact: github-username)';
const LEAGUES_URL = 'https://poe.ninja/poe2/api/economy/leagues';
const OVERVIEW_URL = 'https://poe.ninja/poe2/api/economy/exchange/current/overview';

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) {
    throw new Error(`poe.ninja request failed: ${res.status} ${res.statusText} (${url})`);
  }
  return res.json();
}

/**
 * Per spec: never hardcode "Standard" as the default — pick index 0 (the
 * current challenge league) unless the caller explicitly asks for another
 * league id (e.g. via POE2_LEAGUE=Standard, since Standard always has
 * currency-exchange orders open and is useful for testing this pipeline).
 */
export async function getActiveLeague(preferredId) {
  const leagues = await getJson(LEAGUES_URL);
  if (!Array.isArray(leagues) || leagues.length === 0) {
    throw new Error('poe.ninja returned no leagues');
  }
  if (preferredId) {
    const match = leagues.find((l) => l.id === preferredId);
    if (match) return match;
    console.warn(`League "${preferredId}" not found in ${JSON.stringify(leagues.map((l) => l.id))}, falling back to index 0.`);
  }
  return leagues[0];
}

export async function getOverview(leagueId, type) {
  const url = `${OVERVIEW_URL}?league=${encodeURIComponent(leagueId)}&type=${encodeURIComponent(type)}`;
  return getJson(url);
}

// Every category poe.ninja's PoE2 exchange overview supports (per docs/SPEC.md §3
// Step B). "Omens" are not their own category — they live inside `Ritual`.
export const CATEGORIES = [
  'Currency',
  'Fragments',
  'Abyss',
  'UncutGems',
  'LineageSupportGems',
  'Essences',
  'SoulCores',
  'Idols',
  'Runes',
  'Ritual',
  'Expedition',
  'Delirium',
  'Breach',
  'Verisium',
];

/**
 * Fetches every category's overview sequentially, so candidates can be
 * found across the whole exchange (omens, runes, abyss jewels, etc.), not
 * just the base Currency orbs. Per spec guardrail (§7): 500-1000ms delay
 * between requests to stay polite to poe.ninja.
 */
export async function getAllOverviews(leagueId, categories = CATEGORIES, delayMs = 700) {
  const overviews = [];
  for (let i = 0; i < categories.length; i++) {
    const type = categories[i];
    const overview = await getOverview(leagueId, type);
    overviews.push({ category: type, overview });
    if (i < categories.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return overviews;
}
