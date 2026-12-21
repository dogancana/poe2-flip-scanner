const USER_AGENT = 'poe2-flip-scanner-poc/0.1 (contact: github-username)';
const SOURCE_URL = 'https://poe2db.tw/Currency_Exchange';

// Verified against the live page: each item renders as
//   <a ... href="...">Item Name</a><span>1234</span>
// with no <table> markup at all (card/grid layout), so a table parser
// would silently find nothing — this regex matches the real structure.
const ITEM_PATTERN = /<a [^>]*href="[^"]+">([^<]+)<\/a><span>([0-9,]+)<\/span>/g;

export function normalizeName(name) {
  return name.trim().toLowerCase();
}

/**
 * Fetches and parses PoE2DB's Currency Exchange page into a
 * normalized-name -> gold-fee map.
 *
 * Per spec guardrails: this should only run weekly/manually in the real
 * pipeline (fees only change on patches), and must validate the parse
 * before it's trusted, rather than silently committing a broken scrape.
 */
export async function fetchGoldCosts() {
  const res = await fetch(SOURCE_URL, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) {
    throw new Error(`PoE2DB request failed: ${res.status} ${res.statusText}`);
  }
  const html = await res.text();

  const costsByName = {};
  let match;
  let count = 0;
  while ((match = ITEM_PATTERN.exec(html)) !== null) {
    const name = match[1].trim();
    const fee = Number(match[2].replace(/,/g, ''));
    if (!name || Number.isNaN(fee)) continue;
    costsByName[normalizeName(name)] = fee;
    count++;
  }

  const anchors = ['chaos orb', 'divine orb', 'exalted orb'];
  const missingAnchors = anchors.filter((a) => !(a in costsByName));
  if (missingAnchors.length > 0) {
    throw new Error(
      `PoE2DB parse looks broken — missing anchor items: ${missingAnchors.join(', ')}. ` +
        'Refusing to use this result (page structure may have changed).',
    );
  }
  if (count < 100) {
    throw new Error(`PoE2DB parse looks broken — only found ${count} items, expected several hundred.`);
  }

  return { costsByName, rawCount: count, fetchedAt: new Date().toISOString() };
}
