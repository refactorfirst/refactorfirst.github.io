// Client-side bindings for the enhanced report tables (plan Phase 5). The
// renderer produces toolbar/pagination/sortable-header markup; this module
// attaches behaviour to it after each render and reports state changes back
// to the caller (components/report-view.jsx), which re-renders the report
// with the new table state. It also injects the search inputs (the template
// cannot contain <input> elements — they are stripped from untrusted markup
// by the sanitizer, so trusted JS inserts them).

import { debounce } from './search.js';
import {
  TABLE_CONFIG,
  getTableDescriptor,
  columnValue,
  filterTableData,
  sortTableData,
  resolveSortKey,
  exportTableToCsv,
  copyCellContent
} from './table-operations.js';

/**
 * Injects the trusted filter input and clear button for a rendered table.
 *
 * @param {Element} slot - Toolbar slot that receives the controls.
 * @param {string} tableId - Stable table identifier.
 * @param {string} caption - Human-readable table caption.
 * @param {string} currentTerm - Current filter value.
 * @param {number} debounceMs - Input debounce delay.
 * @param {Function} onTableAction - State-change callback.
 */
function buildSearchControl(slot, tableId, caption, currentTerm, debounceMs, onTableAction) {
  const inputId = `rf-search-${tableId}`;
  const matchId = `rf-match-${tableId}`;

  // Screen-reader-only label: the visible prompt lives in the input's
  // placeholder (like the site's "Search repositories..." box) and
  // disappears as the user types.
  const label = document.createElement('label');
  label.setAttribute('for', inputId);
  label.className = 'rf-search-label';
  label.textContent = 'Filter table';

  const input = document.createElement('input');
  input.type = 'search';
  input.id = inputId;
  input.placeholder = 'Filter table...';
  input.setAttribute('data-rf-search', tableId);
  input.setAttribute('aria-label', `Filter the ${caption} table`);
  // The live region that announces the match count (rendered by the
  // template); describe the input with it.
  input.setAttribute('aria-describedby', matchId);
  input.autocomplete = 'off';
  input.value = currentTerm;

  // Clear control overlaid on the input's right edge; only offered while
  // the box holds a term (CSS hides it, `hidden` keeps it out of the
  // accessibility tree entirely).
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'rf-search-clear';
  clear.setAttribute('aria-label', `Clear the ${caption} table filter`);
  clear.title = `Clear the ${caption} table filter`;
  clear.textContent = '×';
  clear.hidden = currentTerm === '';

  const applySearch = value =>
    onTableAction(tableId, { search: value, page: 1 }, { restoreFocus: true });
  const clearSearch = () => {
    input.value = '';
    clear.hidden = true;
    applySearch('');
  };
  const debounced = debounce(() => applySearch(input.value), debounceMs);
  input.addEventListener('input', () => {
    clear.hidden = input.value === '';
    if (debounceMs <= 0) {
      applySearch(input.value);
    } else {
      debounced();
    }
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      clearSearch();
    }
  });
  clear.addEventListener('click', clearSearch);

  slot.appendChild(label);
  slot.appendChild(input);
  slot.appendChild(clear);
}

/** Binds sort buttons for a table to state updates. */
function bindSortButtons(root, tableId, descriptor, state, onTableAction, config = TABLE_CONFIG) {
  // The renderer applies the configured default sort when no state exists;
  // toggling must start from that effective sort, not the empty state, so
  // clicking the default-sorted column flips its direction immediately.
  const effectiveSortKey = resolveSortKey(
    descriptor.columns, state.sortKey ?? config.sorting.defaultSortColumn);
  const effectiveSortDir = state.sortDir === 'desc' || state.sortDir === 'asc'
    ? state.sortDir
    : config.sorting.defaultSortDirection;
  root.querySelectorAll(`[data-rf-sort="${tableId}"]`).forEach(button => {
    button.addEventListener('click', () => {
      const sortKey = button.dataset.sortKey;
      const sameColumn = effectiveSortKey === sortKey;
      onTableAction(tableId, {
        sortKey,
        sortDir: sameColumn && effectiveSortDir === 'asc' ? 'desc' : 'asc',
        page: 1
      });
    });
  });
}

/** Binds previous and next controls for a paginated table. */
function bindPagination(root, tableId, state, onTableAction) {
  const currentPage = Number.isFinite(Number(state.page)) ? Number(state.page) : 1;
  root.querySelectorAll(`[data-rf-page="${tableId}"]`).forEach(button => {
    button.addEventListener('click', () => {
      if (button.disabled) return;
      const dir = button.dataset.pageDir === 'next' ? 1 : -1;
      const target = currentPage + dir;
      if (target < 1) return;
      onTableAction(tableId, { page: target });
    });
  });
}

/** Binds CSV export controls using the table's current filter and sort state. */
function bindExport(root, tableId, descriptor, state, data, config = TABLE_CONFIG) {
  root.querySelectorAll(`[data-rf-export="${tableId}"]`).forEach(button => {
    button.addEventListener('click', () => {
      const rows = descriptor.getRows(data);
      const filterText = row =>
        descriptor.columns.map(col => String(columnValue(col, row))).join(' ');
      const filtered = filterTableData(rows, state.search, filterText);
      // No explicit sort state means the table displays the config default
      // (priority ascending); the export must match what is on screen. With
      // sorting disabled the renderer keeps the report order, so the export
      // must not sort either.
      const sortKey = config.sorting.enabled
        ? resolveSortKey(
          descriptor.columns, state.sortKey ?? config.sorting.defaultSortColumn)
        : null;
      const sortDir = state.sortDir === 'desc' || state.sortDir === 'asc'
        ? state.sortDir
        : config.sorting.defaultSortDirection;
      const sorted = sortTableData(
        filtered,
        sortKey,
        sortDir,
        (row, key) => columnValue(descriptor.columns.find(col => col.key === key), row)
      );
      exportTableToCsv(
        sorted,
        descriptor.columns.map(col => ({ key: col.key, label: col.label })),
        descriptor.id,
        { valueFor: (row, key) => columnValue(descriptor.columns.find(col => col.key === key), row) }
      );
    });
  });
}

// Wide tables get a horizontal scrollbar only when they actually overflow:
// an unconditional overflow-x would create a scroll container and break the
// viewport-sticky header. Measured after every (re-)render — table state
// changes always flow through enhanceTables — and once on window resize.
/** Toggles horizontal scrolling only on table wrappers that overflow. */
function measureHorizontalScroll(root) {
  root.querySelectorAll('.rf-table-scroll[data-rf-scroll]').forEach(wrapper => {
    wrapper.classList.toggle(
      'rf-scroll-x-enabled',
      wrapper.scrollWidth > wrapper.clientWidth + 1
    );
  });
}

// Once overflow-x makes the wrapper a scroll container, `position: sticky`
// constrains the header to that (horizontally-only scrolling) container and
// it stops pinning to the viewport. refreshStickyHeaders restores the pin
// for those wrappers by translating the header cells down by the amount the
// viewport has scrolled past the table's top, clamped so the header never
// leaves the table's box. Wrappers that fit keep pure CSS stickiness (and
// any stale transform from an earlier overflowing render is cleared).
/** Keeps headers viewport-sticky when their table wrapper scrolls horizontally. */
function refreshStickyHeaders(root) {
  root.querySelectorAll('.rf-table-scroll[data-rf-scroll]').forEach(wrapper => {
    const table = wrapper.querySelector('table[data-rf-table]');
    const headers = table?.querySelectorAll('thead th');
    if (!table || !headers || headers.length === 0) return;
    let value = '';
    if (wrapper.classList.contains('rf-scroll-x-enabled')) {
      const thead = table.querySelector('thead');
      const tableRect = table.getBoundingClientRect();
      // The thead's layout box is unaffected by previously applied
      // transforms, so it anchors the resting position (which sits below the
      // table top whenever a caption precedes it).
      const headRect = thead ? thead.getBoundingClientRect() : tableRect;
      const maxOffset = Math.max(
        tableRect.height - (headRect.top - tableRect.top) - headRect.height, 0);
      const offset = Math.min(Math.max(-headRect.top, 0), maxOffset);
      if (offset > 0) value = `translateY(${offset}px)`;
    }
    headers.forEach(th => { th.style.transform = value; });
  });
}

// Window listeners are bound once; every enhanceTables call repoints them at
// the report's current container so they never act on detached DOM.
let windowListenersBound = false;
let boundRoot = null;

/** Installs the shared resize and scroll listeners and targets the latest root. */
function bindWindowResizeMeasure(root) {
  boundRoot = root;
  if (windowListenersBound || typeof window === 'undefined') return;
  windowListenersBound = true;
  window.addEventListener('resize', () => {
    if (!boundRoot) return;
    measureHorizontalScroll(boundRoot);
    refreshStickyHeaders(boundRoot);
  });
  window.addEventListener('scroll', () => {
    if (boundRoot) refreshStickyHeaders(boundRoot);
  }, { passive: true });
}

/** Makes body cells keyboard-operable copy targets with result feedback. */
function bindCopyableCells(table, onCopy) {
  table.querySelectorAll('tbody td').forEach(cell => {
    cell.setAttribute('tabindex', '0');
    cell.setAttribute('data-rf-copy', '');
    cell.setAttribute('title', 'Click to copy this cell');
    const copy = () => {
      // Use textContent so inline markup does not split class names or suffixes.
      const entries = cell.querySelector('br, .rf-break-relationship') ? cell.cloneNode(true) : cell;
      entries.querySelectorAll('br').forEach(br => br.replaceWith(' '));
      entries.querySelectorAll('.rf-break-relationship').forEach(entry => entry.after(' '));
      const text = entries.textContent.trim();
      copyCellContent(text).then(ok => onCopy(ok, text));
    };
    cell.addEventListener('click', event => {
      if (event.target?.closest?.('a')) return;
      copy();
    });
    cell.addEventListener('keydown', event => {
      if (event.target?.closest?.('a')) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        copy();
      }
    });
  });
}

/**
 * Binds all interactive table controls found in the rendered report DOM.
 *
 * @param {Element} root - Rendered report container.
 * @param {object} [options]
 * @param {object} [options.data] - Raw report JSON (feeds CSV export).
 * @param {object} [options.tableStates] - Current per-table UI state.
 * @param {Function} [options.onTableAction] - (tableId, patch, meta) => void;
 *   the caller applies the patch and re-renders.
 * @param {Function} [options.onCopy] - (ok, text) => void copy feedback.
 * @param {object} [options.config] - TABLE_CONFIG overrides.
 * @param {number} [options.debounceMs] - Search input debounce override.
 */
export function enhanceTables(root, options = {}) {
  const {
    data = {},
    tableStates = {},
    onTableAction = () => {},
    onCopy = () => {},
    config = TABLE_CONFIG,
    debounceMs = config.search.debounceMs
  } = options;

  root.querySelectorAll('table[data-rf-table]').forEach(table => {
    const tableId = table.getAttribute('data-rf-table');
    const descriptor = getTableDescriptor(data, tableId);
    if (!descriptor) return;
    const state = tableStates[tableId] ?? {};

    if (config.search.enabled) {
      const slot = root.querySelector(`[data-rf-search-slot="${tableId}"]`);
      if (slot) {
        buildSearchControl(
          slot, tableId, descriptor.caption, state.search ?? '', debounceMs, onTableAction);
      }
      const match = root.querySelector(`[data-rf-match="${tableId}"]`);
      if (match && !match.id) match.id = `rf-match-${tableId}`;
    }
    if (config.sorting.enabled) bindSortButtons(root, tableId, descriptor, state, onTableAction, config);
    bindPagination(root, tableId, state, onTableAction);
    if (config.export.enabled) bindExport(root, tableId, descriptor, state, data, config);
    if (config.copy.enabled) bindCopyableCells(table, onCopy);
  });

  measureHorizontalScroll(root);
  refreshStickyHeaders(root);
  bindWindowResizeMeasure(root);
}
