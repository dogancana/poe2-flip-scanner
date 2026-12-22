const DATA_URLS = ['../public/data/opportunities.poc.json', '../public/data/opportunities.json', 'data/opportunities.json'];

const state = {
  all: [],
  filtered: [],
  sortKey: 'flipScore',
  sortDir: 'desc',
  search: '',
  category: '',
  minVolume: 0,
  maxEntryCost: null,
  watchlistOnly: false,
};

const el = {
  metaBar: document.getElementById('metaBar'),
  statusBox: document.getElementById('statusBox'),
  controls: document.getElementById('controls'),
  searchInput: document.getElementById('searchInput'),
  categorySelect: document.getElementById('categorySelect'),
  minVolumeInput: document.getElementById('minVolumeInput'),
  maxEntryCostInput: document.getElementById('maxEntryCostInput'),
  watchlistOnly: document.getElementById('watchlistOnly'),
  resultCount: document.getElementById('resultCount'),
  resultsBody: document.getElementById('resultsBody'),
  footnote: document.getElementById('footnote'),
  headers: document.querySelectorAll('thead th[data-sort]'),
};

const STATUS_BOX_BASE = 'mb-4 rounded-md border px-[18px] py-4';

async function loadData() {
  for (const url of DATA_URLS) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      return { data: await res.json(), url };
    } catch {
      // try next candidate path
    }
  }
  return null;
}

function showError(message) {
  el.statusBox.hidden = false;
  el.statusBox.className = `${STATUS_BOX_BASE} border-bad-dim bg-panel text-[#ffb3af]`;
  el.statusBox.innerHTML = message;
}

function formatRelativeTime(iso) {
  const then = new Date(iso).getTime();
  const diffMs = Date.now() - then;
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function formatAbsoluteTime(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function renderMeta(data) {
  const parts = [
    `<span><strong class="font-semibold text-sand">League:</strong> ${data.league}</span>`,
    `<span><strong class="font-semibold text-sand">Main currency:</strong> ${data.mainCurrency}</span>`,
    `<span title="${formatAbsoluteTime(data.fetchedAt)}"><strong class="font-semibold text-sand">Data fetched:</strong> ${formatRelativeTime(data.fetchedAt)} (${formatAbsoluteTime(data.fetchedAt)})</span>`,
    `<span><strong class="font-semibold text-sand">Categories:</strong> ${data.categoriesFetched.length}</span>`,
  ];
  el.metaBar.innerHTML = parts.join('');
}

function renderFootnote(data) {
  const bits = [];
  bits.push(`${data.results.length} candidate${data.results.length === 1 ? '' : 's'} total (volume floor: ${data.volumeFloorDivine} ${data.mainCurrency}-equivalent).`);
  if (Number.isFinite(data.introCurrencyLimit)) {
    bits.push(`${data.excludedForBudget} excluded for exceeding the ${data.introCurrencyLimit} ${data.mainCurrency} intro budget.`);
  }
  if (data.unmatchedCount) {
    bits.push(`${data.unmatchedCount} lines skipped (no anchor-currency pairing found).`);
  }
  bits.push('Flip score ranks by recent volatility weighted by trade volume — it is a shortlist signal, not a guaranteed profit. Always re-check live rates in-game before trading.');
  el.footnote.innerHTML = bits.map((b) => `<span>${b}</span>`).join(' ');
}

function populateCategoryOptions(results) {
  const categories = [...new Set(results.map((r) => r.category))].sort();
  for (const cat of categories) {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    el.categorySelect.appendChild(opt);
  }
}

function applyFilters() {
  const search = state.search.trim().toLowerCase();
  state.filtered = state.all.filter((r) => {
    if (search && !r.item.toLowerCase().includes(search)) return false;
    if (state.category && r.category !== state.category) return false;
    if ((r.volumeInMainCurrency ?? 0) < state.minVolume) return false;
    if (state.maxEntryCost !== null && (r.entryCostInMainCurrency ?? Infinity) > state.maxEntryCost) return false;
    if (state.watchlistOnly && !r.watchlisted) return false;
    return true;
  });
  applySort();
}

function applySort() {
  const { sortKey, sortDir } = state;
  const dir = sortDir === 'asc' ? 1 : -1;
  state.filtered = [...state.filtered].sort((a, b) => {
    let av = a[sortKey];
    let bv = b[sortKey];
    if (typeof av === 'string' || typeof bv === 'string') {
      av = av ?? '';
      bv = bv ?? '';
      return dir * String(av).localeCompare(String(bv));
    }
    av = av ?? -Infinity;
    bv = bv ?? -Infinity;
    return dir * (av - bv);
  });
  render();
}

function changeClass(pct) {
  if (pct === null || pct === undefined || pct === 0) return '';
  return pct > 0 ? 'text-okay' : 'text-bad';
}

function formatPct(pct) {
  if (pct === null || pct === undefined) return 'n/a';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function formatNum(n, digits = 2) {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  return n.toFixed(digits);
}

// Mobile (default) renders each <tr> as a stacked card and each <td> as a
// label+value row; md: switches everything back to a normal table via
// Tailwind's responsive display utilities.
const ROW_CELL_BASE = 'block border-b border-line py-2.5 last:border-b-0 md:table-cell md:border-b-0 md:py-4';
const NUM_CELL = `${ROW_CELL_BASE} flex items-center justify-between gap-3 tabular-nums md:justify-end md:px-3 md:text-right`;

function numCell(labelText, valueHtml) {
  return `<td class="${NUM_CELL}"><span class="text-[11px] uppercase tracking-wide text-ink-faint md:hidden">${labelText}</span><span>${valueHtml}</span></td>`;
}

function render() {
  const mainCurrency = currentMainCurrency || '';
  el.resultCount.textContent = `${state.filtered.length} of ${state.all.length} shown`;

  if (state.filtered.length === 0) {
    el.resultsBody.innerHTML =
      '<tr class="block md:table-row"><td class="block px-3 py-8 text-center text-ink-faint md:table-cell" colspan="6">No candidates match the current filters.</td></tr>';
    return;
  }

  el.resultsBody.innerHTML = state.filtered
    .map((r) => {
      const star = r.watchlisted ? ' <span class="text-gold">★</span>' : '';
      return `
        <tr class="mb-3 block rounded-lg border border-line bg-panel px-4 last:mb-0 md:mb-0 md:table-row md:rounded-none md:border-0 md:bg-transparent md:px-0 md:hover:bg-row-hover">
          <td class="${ROW_CELL_BASE} pt-3.5 md:max-w-[420px] md:px-3 md:pt-4" title="${r.item}">
            <div class="truncate text-base font-semibold text-ink md:truncate">${r.item}${star}</div>
            <div class="mt-1 whitespace-normal text-xs text-ink-dim md:truncate" title="${r.direction}">${r.direction}</div>
          </td>
          ${numCell('Entry cost', `${formatNum(r.entryCostInMainCurrency)} ${mainCurrency}`)}
          ${numCell('Volume', formatNum(r.volumeInMainCurrency))}
          ${numCell('Recent &Delta;%', `<span class="${changeClass(r.recentChangePct)}">${formatPct(r.recentChangePct)}</span>`)}
          ${numCell('Flip score', formatNum(r.flipScore, 1))}
          ${numCell('Profit/100k gold', formatNum(r.profitPer100kGold, 3))}
        </tr>`;
    })
    .join('');
}

function updateSortIndicators() {
  el.headers.forEach((th) => {
    const existing = th.querySelector('.sort-arrow');
    if (existing) existing.remove();
    if (th.dataset.sort === state.sortKey) {
      const arrow = document.createElement('span');
      arrow.className = 'sort-arrow ml-1 text-[10px] text-gold';
      arrow.textContent = state.sortDir === 'asc' ? '▲' : '▼';
      th.appendChild(arrow);
    }
  });
}

let currentMainCurrency = '';

function wireControls() {
  el.searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    applyFilters();
  });
  el.categorySelect.addEventListener('change', (e) => {
    state.category = e.target.value;
    applyFilters();
  });
  el.minVolumeInput.addEventListener('input', (e) => {
    state.minVolume = Number(e.target.value) || 0;
    applyFilters();
  });
  el.maxEntryCostInput.addEventListener('input', (e) => {
    state.maxEntryCost = e.target.value === '' ? null : Number(e.target.value);
    applyFilters();
  });
  el.watchlistOnly.addEventListener('change', (e) => {
    state.watchlistOnly = e.target.checked;
    applyFilters();
  });

  el.headers.forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortKey = key;
        state.sortDir = key === 'item' || key === 'category' ? 'asc' : 'desc';
      }
      updateSortIndicators();
      applySort();
    });
  });
}

async function main() {
  wireControls();

  const loaded = await loadData();
  if (!loaded) {
    showError(
      'Could not load opportunity data. Run <code class="rounded bg-void px-1.5 py-px text-gold">npm run poc</code> from the repo root first, ' +
        'then serve this project from the repo root (e.g. <code class="rounded bg-void px-1.5 py-px text-gold">python3 -m http.server</code>) and open ' +
        '<code class="rounded bg-void px-1.5 py-px text-gold">/src/index.html</code>.',
    );
    el.resultsBody.innerHTML =
      '<tr class="block md:table-row"><td class="block px-3 py-8 text-center text-ink-faint md:table-cell" colspan="6">No data loaded.</td></tr>';
    return;
  }

  const { data } = loaded;
  currentMainCurrency = data.mainCurrency;
  state.all = data.results;

  renderMeta(data);
  renderFootnote(data);
  populateCategoryOptions(data.results);
  el.controls.hidden = false;
  updateSortIndicators();
  applyFilters();
}

main();
