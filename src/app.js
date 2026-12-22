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
  headers: document.querySelectorAll('thead th.sortable'),
};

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
  el.statusBox.classList.add('error');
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
    `<span><strong>League:</strong> ${data.league}</span>`,
    `<span><strong>Main currency:</strong> ${data.mainCurrency}</span>`,
    `<span title="${formatAbsoluteTime(data.fetchedAt)}"><strong>Data fetched:</strong> ${formatRelativeTime(data.fetchedAt)} (${formatAbsoluteTime(data.fetchedAt)})</span>`,
    `<span><strong>Categories:</strong> ${data.categoriesFetched.length}</span>`,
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
  return pct > 0 ? 'change-pos' : 'change-neg';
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

function render() {
  const mainCurrency = currentMainCurrency || '';
  el.resultCount.textContent = `${state.filtered.length} of ${state.all.length} shown`;

  if (state.filtered.length === 0) {
    el.resultsBody.innerHTML = '<tr class="empty-row"><td colspan="6">No candidates match the current filters.</td></tr>';
    return;
  }

  el.resultsBody.innerHTML = state.filtered
    .map((r) => {
      return `
        <tr>
          <td class="item-cell">
            <div class="item-name${r.watchlisted ? ' watchlisted' : ''}" title="${r.item}">${r.item}</div>
            <div class="pair-text" title="${r.direction}">${r.direction}</div>
          </td>
          <td class="num" data-label="Entry cost">${formatNum(r.entryCostInMainCurrency)} ${mainCurrency}</td>
          <td class="num" data-label="Volume">${formatNum(r.volumeInMainCurrency)}</td>
          <td class="num ${changeClass(r.recentChangePct)}" data-label="Recent &Delta;%">${formatPct(r.recentChangePct)}</td>
          <td class="num" data-label="Flip score">${formatNum(r.flipScore, 1)}</td>
          <td class="num" data-label="Profit/100k gold">${formatNum(r.profitPer100kGold, 3)}</td>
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
      arrow.className = 'sort-arrow';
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
      'Could not load opportunity data. Run <code>npm run poc</code> from the repo root first, ' +
        'then serve this project from the repo root (e.g. <code>python3 -m http.server</code>) and open ' +
        '<code>/src/index.html</code>.',
    );
    el.resultsBody.innerHTML = '<tr class="empty-row"><td colspan="6">No data loaded.</td></tr>';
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
