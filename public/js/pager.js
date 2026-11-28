// Shared pagination control: "Showing a–b of N", rows-per-page select and
// first/prev/numbered/next/last buttons. Used by the jobs table (client-side
// paging) and the Activity log (server-side paging).
//
// createPager(root, { pageSizes, pageSize, storageKey, label, onChange })
//   onChange({ page, pageSize }) fires when the user picks a page or page size.
// Returns { update({ page, pageSize, total }), get state() }.
import { html, raw } from './util.js';
import { getPref, setPref } from './prefs.js';

// Page size is a per-user preference (saved on the server, see prefs.js).
function readSize(key, fallback, sizes) {
  const v = Number(getPref(key, fallback));
  return sizes.includes(v) ? v : fallback;
}

function saveSize(key, v) {
  setPref(key, v);
}

/** Page numbers to show: always first/last, a window around the current page, '…' gaps. */
function pageList(page, pages) {
  const out = [];
  const lo = Math.max(2, page - 1);
  const hi = Math.min(pages - 1, page + 1);
  out.push(1);
  if (lo > 2) out.push('…');
  for (let p = lo; p <= hi; p++) out.push(p);
  if (hi < pages - 1) out.push('…');
  if (pages > 1) out.push(pages);
  return out;
}

export function createPager(root, { pageSizes = [10, 25, 50, 100], pageSize, storageKey, label = 'items', onChange } = {}) {
  const state = {
    page: 1,
    pageSize: storageKey ? readSize(storageKey, pageSize || pageSizes[0], pageSizes) : (pageSize || pageSizes[0]),
    total: 0,
  };
  root.classList.add('pager');
  root.setAttribute('aria-label', 'Pagination');

  function render() {
    const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
    const from = state.total ? (state.page - 1) * state.pageSize + 1 : 0;
    const to = Math.min(state.total, state.page * state.pageSize);
    const btn = (p, text, aria, disabled, current = false) => html`<button type="button" class="btn btn-sm pager-btn ${current ? 'current' : ''}" data-page="${p}" aria-label="${aria}" ${raw(current ? 'aria-current="page"' : '')} ${raw(disabled ? 'disabled' : '')}>${text}</button>`;
    const nums = pageList(state.page, pages)
      .map((p) => (p === '…'
        ? '<span class="pager-gap" aria-hidden="true">…</span>'
        : btn(p, String(p), `Page ${p}`, false, p === state.page)))
      .join('');
    root.innerHTML = html`
      <span class="hint pager-info">${state.total ? `Showing ${from}–${to} of ${state.total} ${label}` : `No ${label}`}</span>
      <label class="pager-size"><span>Rows</span>
        <select aria-label="Rows per page">${raw(pageSizes.map((s) => html`<option value="${s}" ${raw(s === state.pageSize ? 'selected' : '')}>${s}</option>`).join(''))}</select>
      </label>
      <div class="pager-pages">
        ${raw(btn(1, '«', 'First page', state.page <= 1))}
        ${raw(btn(state.page - 1, '‹', 'Previous page', state.page <= 1))}
        ${raw(nums)}
        ${raw(btn(state.page + 1, '›', 'Next page', state.page >= pages))}
        ${raw(btn(pages, '»', 'Last page', state.page >= pages))}
      </div>`;
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b || b.disabled) return;
    const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
    const p = Math.min(pages, Math.max(1, Number(b.dataset.page)));
    if (p === state.page) return;
    state.page = p;
    render();
    onChange?.({ page: state.page, pageSize: state.pageSize });
  });

  root.addEventListener('change', (e) => {
    if (e.target.tagName !== 'SELECT') return;
    // Keep the first visible row on screen when the page size changes.
    const firstRow = (state.page - 1) * state.pageSize;
    state.pageSize = Number(e.target.value);
    state.page = Math.floor(firstRow / state.pageSize) + 1;
    if (storageKey) saveSize(storageKey, state.pageSize);
    render();
    onChange?.({ page: state.page, pageSize: state.pageSize });
  });

  // Server preferences arrived (e.g. first visit in this browser): apply the saved size.
  if (storageKey) {
    window.addEventListener('prefsloaded', () => {
      const size = readSize(storageKey, state.pageSize, pageSizes);
      if (size === state.pageSize) return;
      state.pageSize = size;
      state.page = 1;
      render();
      onChange?.({ page: state.page, pageSize: state.pageSize });
    });
  }

  render();
  return {
    update({ page, pageSize: size, total }) {
      if (Number.isFinite(total)) state.total = total;
      if (Number.isFinite(size)) state.pageSize = size;
      const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
      if (Number.isFinite(page)) state.page = page;
      state.page = Math.min(pages, Math.max(1, state.page));
      render();
    },
    get state() { return { ...state }; },
  };
}
