// Phase 5: <ReportView> client component — ports the report-rendering
// integration suite to the React report page, plus client-only behaviors
// (widget gating, retry, ?branch= deep links, template/auth failures).
import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { sharedNextNavigationMock } from './next-navigation-stub';

let currentSearch = '';
mock.module('next/navigation', () => sharedNextNavigationMock({
  usePathname: () => '/junit-team/junit4',
  useSearchParams: () => new URLSearchParams(currentSearch)
}));
const renderedScripts = [];
mock.module('next/script', () => ({
  default: props => {
    renderedScripts.push(props);
    return null; // widget scripts are marked manually in tests
  }
}));

import { render, waitFor, cleanup, installRtlDom } from './rtl';
import { jsx as _jsx } from 'react/jsx-runtime';
import ReportView from '../../components/report-view';
import { markWidgetReady, resetWidgetRegistry } from '../../lib/widget-loader';
import * as widgetLoader from '../../lib/widget-loader';
import { BRANCH_RESOLVED_EVENT } from '../../lib/breadcrumbs.js';

installRtlDom();

const sampleJson = JSON.parse(
  fs.readFileSync(path.join(import.meta.dir, '../fixtures/junit4-report.json'), 'utf8')
);
const reportTemplate = fs.readFileSync(
  path.join(import.meta.dir, '../../assets/refactor-first-report.mustache'), 'utf8'
);

let mockFetch;

const TEMPLATE_URL = '/assets/refactor-first-report.mustache';

function respondJsonFor(data, { remoteTemplate = '<article>remote-template</article>' } = {}) {
  mockFetch.mockImplementation(requested => {
    const url = String(requested);
    if (url.endsWith(TEMPLATE_URL)) {
      return Promise.resolve({ ok: true, text: () => Promise.resolve(reportTemplate) });
    }
    if (url.endsWith('.refactorfirst/refactor-first.json')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
    }
    if (url.endsWith('.refactorfirst/refactor-first-report.mustache')) {
      return Promise.resolve({ ok: true, text: () => Promise.resolve(remoteTemplate) });
    }
    return Promise.resolve({ ok: false, status: 404 });
  });
}

async function renderReport(props = {}) {
  const utils = render(_jsx(ReportView, {
    username: 'junit-team',
    repository: 'junit4',
    ...props
  }));
  await waitFor(() => {
    const settled = utils.container.querySelector('.error-page') !== null
      || typeof window.showPopup === 'function';
    expect(settled).toBe(true);
  });
  return utils;
}

beforeEach(() => {
  currentSearch = '';
  renderedScripts.length = 0;
  resetWidgetRegistry();
  window.Vizdom = undefined;
  delete window.showPopup;
  delete window.hidePopup;
  delete window.createForceGraph;
  delete window.classGraph_dot;
  delete window.packageGraph_dot;
  // Each enhanced-table interaction re-renders the report; drop the marker so
  // tests observe the binding effect each time.
  document.documentElement.removeAttribute('data-rf-esc-bound');
  mockFetch = spyOn(global, 'fetch');
});
afterEach(() => {
  mockFetch.mockRestore();
  cleanup();
  window.Vizdom = undefined;
  window.Chart = undefined;
});

describe('ReportView', () => {

  test('renders all report sections', async () => {
    respondJsonFor(sampleJson);
    const { container } = await renderReport();

    expect(container.querySelector('h1').textContent).toContain('RefactorFirst');
    expect(container.textContent).toContain('JUnit 4.13.3-SNAPSHOT');
    expect(container.textContent).toContain('Number of classes: 335');
    expect(container.querySelector('#classGraph')).not.toBeNull();
    expect(container.textContent).toContain('Class Relationship Removal Priority');
    expect(container.textContent).toContain('Package Relationship Removal Priority');
    expect(container.textContent).toContain('God Classes');
    expect(container.querySelector('canvas#chart_GOD')).not.toBeNull();
    expect(container.textContent).toContain('Change Proneness Rank');
    expect(container.textContent).toContain('Largest Class Cycle');
    expect(container.textContent).toContain('Last Published:');
  });

  test('loads Sigma and Graphology with pinned subresource integrity metadata', async () => {
    respondJsonFor(sampleJson);
    await renderReport();

    for (const name of ['sigma', 'graphology']) {
      const script = renderedScripts.find(props => props.src.includes(name === 'sigma' ? 'sigma.js' : 'graphology'));
      expect(script).toBeDefined();
      expect(script.integrity).toMatch(/^sha384-/);
      expect(script.crossOrigin).toBe('anonymous');
    }
  });

  test('wires popup globals via enhanceReport', async () => {
    respondJsonFor(sampleJson);
    await renderReport();
    expect(window.classGraph_dot).toContain('strict digraph');
    expect(window.packageGraph_dot).toContain('strict digraph');
    expect(typeof window.showPopup).toBe('function');
    expect(typeof window.createForceGraph).toBe('function');
    expect(typeof window.hidePopup).toBe('function');
  });

  test('initializes bubble charts once the Chart widget is ready', async () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    markWidgetReady('chart');
    respondJsonFor(sampleJson);
    const { container } = await renderReport();
    expect(created.length).toBeGreaterThan(0);
    expect(container.querySelector('canvas#chart_GOD')).not.toBeNull();
  });

  test('renders inline vizdom graphs when the vizdom widget is ready', async () => {
    const renderedSvgs = [];
    window.Vizdom = {
      DotParser: class {
        parse() {
          return {
            to_directed: () => ({
              layout: () => ({
                to_svg: () => ({
                  to_string: () => { renderedSvgs.push(true); return '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>'; }
                })
              })
            })
          };
        }
      }
    };
    markWidgetReady('vizdom');
    respondJsonFor(sampleJson);
    const { container } = await renderReport();
    expect(renderedSvgs.length).toBeGreaterThan(0);
    expect(container.querySelector('#classGraph svg')).not.toBeNull();
  });

  test('renders the inline package graph through vizdom when the widget is ready', async () => {
    const renderedSvgs = [];
    const capturedDots = [];
    window.Vizdom = {
      DotParser: class {
        parse(dot) {
          capturedDots.push(dot);
          return {
            to_directed: () => ({
              layout: () => ({
                to_svg: () => ({
                  to_string: () => { renderedSvgs.push(true); return '<svg xmlns="http://www.w3.org/2000/svg" version="1.1"><g/></svg>'; }
                })
              })
            })
          };
        }
      }
    };
    markWidgetReady('vizdom');
    respondJsonFor(sampleJson);
    const { container } = await renderReport();
    expect(renderedSvgs.length).toBeGreaterThan(0);
    // the package graph renders its flat ellipse DOT through the same vizdom path
    const packageDot = capturedDots.find(dot => dot.includes('label="junit.framework" shape=ellipse'));
    expect(packageDot).toBeDefined();
    expect(packageDot).toContain('color=red style=filled');
    expect(packageDot).not.toContain('compound=true');
    expect(packageDot).not.toContain('subgraph');
    expect(container.querySelector('#packageGraph svg')).not.toBeNull();
  });

  test('shows the analysis-incomplete alert when project.analysisFailed is set', async () => {
    const failedReport = JSON.parse(JSON.stringify(sampleJson));
    failedReport.project.analysisFailed = true;
    respondJsonFor(failedReport);
    const { container } = await renderReport();
    expect(container.textContent).toContain('Analysis incomplete');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  test('hyperlinks the Class Relationship column like the Package Relationships table', async () => {
    respondJsonFor(sampleJson);
    const { container } = await renderReport();
    const table = container.querySelector('table[data-rf-table="class-relationships"]');
    expect(table).not.toBeNull();
    const link = table.querySelector('tbody a[href^="https://github.com/junit-team/junit4"]');
    expect(link).not.toBeNull();
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(container.innerHTML).not.toContain('<a href=https://github.com/junit-team/junit4');
    expect(container.querySelector('.rf-report')).not.toBeNull();
  });

  test('falls back from main to master and exposes data-resolved-branch', async () => {
    mockFetch.mockImplementation(requested => {
      const url = String(requested);
      if (url.includes('/main/.refactorfirst/refactor-first.json')) {
        return Promise.resolve({ ok: false, status: 404 });
      }
      if (url.includes('/master/.refactorfirst/refactor-first.json')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(sampleJson) });
      }
      if (url.endsWith(TEMPLATE_URL)) {
        return Promise.resolve({ ok: true, text: () => Promise.resolve(reportTemplate) });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
    const { container } = await renderReport();
    expect(container.textContent).toContain('JUnit');
    expect(mockFetch.mock.calls.some(c => String(c[0]).includes('/master/'))).toBe(true);
    expect(container.querySelector('[data-resolved-branch="master"]')).not.toBeNull();
  });

  test('shows the not-found error page when no branch has a report', async () => {
    mockFetch.mockImplementation(requested =>
      String(requested).endsWith(TEMPLATE_URL)
        ? Promise.resolve({ ok: true, text: () => Promise.resolve(reportTemplate) })
        : Promise.resolve({ ok: false, status: 404 }));
    const { container } = await renderReport();
    expect(container.querySelector('.error-page')).not.toBeNull();
    expect(container.textContent).toContain('Not Found');
  });

  test('announces the resolved branch once the report loads', async () => {
    const events = [];
    const onResolved = event => events.push(event.detail);
    window.addEventListener(BRANCH_RESOLVED_EVENT, onResolved);
    try {
      respondJsonFor(sampleJson);
      await renderReport();
      expect(events).toEqual([
        { username: 'junit-team', repository: 'junit4', branch: 'main' }
      ]);
    } finally {
      window.removeEventListener(BRANCH_RESOLVED_EVENT, onResolved);
    }
  });

  test('announces master when the default branch falls back to it', async () => {
    mockFetch.mockImplementation(requested => {
      const url = String(requested);
      if (url.includes('/main/.refactorfirst/refactor-first.json')) {
        return Promise.resolve({ ok: false, status: 404 });
      }
      if (url.includes('/master/.refactorfirst/refactor-first.json')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(sampleJson) });
      }
      if (url.endsWith(TEMPLATE_URL)) {
        return Promise.resolve({ ok: true, text: () => Promise.resolve(reportTemplate) });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
    const events = [];
    const onResolved = event => events.push(event.detail);
    window.addEventListener(BRANCH_RESOLVED_EVENT, onResolved);
    try {
      await renderReport();
      expect(events.at(-1)).toEqual(
        { username: 'junit-team', repository: 'junit4', branch: 'master' }
      );
    } finally {
      window.removeEventListener(BRANCH_RESOLVED_EVENT, onResolved);
    }
  });

  test('ignores any repository-provided template and always uses the bundled one', async () => {
    respondJsonFor(sampleJson, { remoteTemplate: '<article>malicious: {{project.name}}</article>' });
    const { container } = await renderReport();
    expect(container.innerHTML).toContain('Class Map');
    expect(container.innerHTML).not.toContain('malicious');
    expect(mockFetch.mock.calls.some(c => String(c[0]).endsWith('refactor-first-report.mustache')
      && !String(c[0]).endsWith(TEMPLATE_URL))).toBe(false);
  });

  test('uses the bundled template when the repo has none', async () => {
    mockFetch.mockImplementation(requested => {
      const url = String(requested);
      if (url.endsWith('.refactorfirst/refactor-first.json')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(sampleJson) });
      }
      if (url.endsWith(TEMPLATE_URL)) {
        return Promise.resolve({ ok: true, text: () => Promise.resolve(reportTemplate) });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
    const { container } = await renderReport();
    expect(container.textContent).toContain('Class Map');
  });

  test('fetches the branch from the ?branch= deep-link query parameter', async () => {
    currentSearch = '?branch=develop';
    respondJsonFor(sampleJson);
    const { container } = await renderReport();
    expect(mockFetch.mock.calls.some(c => String(c[0]).includes('/develop/'))).toBe(true);
    expect(container.querySelector('[data-resolved-branch="develop"]')).not.toBeNull();
  });

  test('a fixed branch prop wins over the query parameter', async () => {
    currentSearch = '?branch=develop';
    respondJsonFor(sampleJson);
    await renderReport({ branch: 'master' });
    expect(mockFetch.mock.calls.some(c => String(c[0]).includes('/develop/'))).toBe(false);
    expect(mockFetch.mock.calls.some(c => String(c[0]).includes('/master/'))).toBe(true);
  });

  test('shows the rate-limit error page on 429 and retries on demand', async () => {
    let blocked = true;
    mockFetch.mockImplementation(requested => {
      const url = String(requested);
      if (url.endsWith(TEMPLATE_URL)) {
        return Promise.resolve({ ok: true, text: () => Promise.resolve(reportTemplate) });
      }
      if (blocked) {
        return Promise.resolve({ ok: false, status: 429 });
      }
      if (url.endsWith('.refactorfirst/refactor-first.json')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(sampleJson) });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
    const { container } = await renderReport();
    expect(container.textContent).toContain('Rate Limit');

    // A retry button must be present; clicking it re-issues the requests
    const retry = container.querySelector('button.retry');
    expect(retry).toBeTruthy();
    blocked = false;
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(retry);
    await waitFor(() => expect(container.textContent).toContain('JUnit'));
  });

  test('shows the template error page when the bundled template cannot load', async () => {
    mockFetch.mockImplementation(() => Promise.resolve({ ok: false, status: 500 }));
    const { container } = await renderReport();
    expect(container.textContent).toContain('template');
    expect(container.querySelector('.error-page')).not.toBeNull();
  });
});

// Progressive widget enhancement: the report markup renders as soon as the
// payload arrives — never delayed on the optional CDN widgets — and the
// chart/WASM-graph enhancements initialize when (and only when) their widget
// reports ready. A widget that never loads leaves the static report fully
// usable, and a payload change retires its still-pending widget callbacks.
describe('progressive widget enhancement', () => {
  test('unsubscribes pending widget callbacks on report replacement and unmount', async () => {
    const subscribe = widgetLoader.onWidgetReady;
    const cleanups = [];
    const registration = spyOn(widgetLoader, 'onWidgetReady').mockImplementation((...args) => {
      const unsubscribe = subscribe(...args);
      const cleanup = mock(() => unsubscribe?.());
      cleanups.push(cleanup);
      return cleanup;
    });
    let utils;
    try {
      respondJsonFor(sampleJson);
      utils = await renderReport();
      expect(cleanups).toHaveLength(2);
      const initialCleanups = [...cleanups];

      utils.rerender(_jsx(ReportView, {
        username: 'junit-team', repository: 'junit4', branch: 'develop'
      }));
      await waitFor(() => {
        expect(utils.container.querySelector('[data-resolved-branch="develop"]')).not.toBeNull();
      });
      for (const cleanup of initialCleanups) expect(cleanup).toHaveBeenCalledTimes(1);
      for (const cleanup of cleanups.slice(-2)) expect(cleanup).not.toHaveBeenCalled();

      utils.unmount();
      for (const cleanup of cleanups) expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      utils?.unmount();
      registration.mockRestore();
    }
  });

  test('renders the report without waiting for widgets to become ready', async () => {
    respondJsonFor(sampleJson); // widgets are never marked ready
    const utils = render(_jsx(ReportView, {
      username: 'junit-team',
      repository: 'junit4'
    }));
    // Tight timeout: the markup must appear as soon as the payload does —
    // not after a multi-second widget-settle window.
    await waitFor(() => {
      expect(utils.container.querySelector('.rf-report h1')).not.toBeNull();
    }, { timeout: 1000 });
  });

  test('builds charts once the chart widget reports ready after the render', async () => {
    const created = [];
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    // The report rendered with the widget still pending: no charts yet.
    expect(created.length).toBe(0);

    window.Chart = function (ctx, config) { created.push(config); };
    markWidgetReady('chart');
    await waitFor(() => {
      expect(created.length).toBeGreaterThan(0);
    });
    expect(utils.container.querySelector('canvas#chart_GOD')).not.toBeNull();
  });

  test('renders inline graphs once vizdom reports ready after the render', async () => {
    const renderedSvgs = [];
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    expect(renderedSvgs.length).toBe(0);

    window.Vizdom = {
      DotParser: class {
        parse() {
          return {
            to_directed: () => ({
              layout: () => ({
                to_svg: () => ({
                  to_string: () => { renderedSvgs.push(true); return '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>'; }
                })
              })
            })
          };
        }
      }
    };
    markWidgetReady('vizdom');
    await waitFor(() => {
      expect(renderedSvgs.length).toBeGreaterThan(0);
    });
    expect(utils.container.querySelector('#classGraph svg')).not.toBeNull();
  });

  test('renders inline graphs when the vizdom module already materialized before the report mounted', async () => {
    // Regression: a visitor who first lands on a directory page and opens a
    // report afterwards (client-side navigation) warms the vizdom wasm during
    // idle time; the module evaluates then (window.Vizdom set) but its mark
    // lands in a widget registry that only exists on report pages, so the
    // registry here has never seen it. The graph enhancement must key off
    // the already-materialized global instead of waiting for a mark that
    // cannot fire again — otherwise the class/package graphs stay empty.
    const renderedSvgs = [];
    window.Vizdom = {
      DotParser: class {
        parse() {
          return {
            to_directed: () => ({
              layout: () => ({
                to_svg: () => ({
                  to_string: () => { renderedSvgs.push(true); return '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>'; }
                })
              })
            })
          };
        }
      }
    };
    respondJsonFor(sampleJson);
    const { container } = await renderReport();
    await waitFor(() => {
      expect(renderedSvgs.length).toBeGreaterThan(0);
    });
    expect(container.querySelector('#classGraph svg')).not.toBeNull();
  });

  test('a payload change retires its still-pending widget callbacks', async () => {
    const created = [];
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    expect(created.length).toBe(0);

    window.Chart = function (ctx, config) { created.push(config); };
    // Branch switch: the payload-1 chart callback must not fire into the
    // replacement report; the fresh payload registers its own callback, so
    // marking the widget ready builds exactly one chart per live canvas.
    const secondJson = JSON.parse(JSON.stringify(sampleJson));
    secondJson.project.name = 'JUnit (develop)';
    mockFetch.mockImplementation(requested => {
      const url = String(requested);
      if (url.endsWith(TEMPLATE_URL)) {
        return Promise.resolve({ ok: true, text: () => Promise.resolve(reportTemplate) });
      }
      if (url.endsWith('/develop/.refactorfirst/refactor-first.json')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(secondJson) });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
    utils.rerender(_jsx(ReportView, {
      username: 'junit-team', repository: 'junit4', branch: 'develop'
    }));
    await waitFor(() => {
      expect(utils.container.textContent).toContain('JUnit (develop)');
    });

    markWidgetReady('chart');
    await waitFor(() => {
      expect(created.length).toBeGreaterThan(0);
    });
    const liveCanvases = utils.container.querySelectorAll('canvas[id^="chart_"]').length;
    expect(created.length).toBe(liveCanvases);
  });
});

// ---------------------------------------------------------------------------
// Enhanced tables (plan: implement-paginated-tables-with-sticky-headers):
// pagination, sorting, search/filter, CSV export and copy-to-clipboard wired
// through ReportView state + enhanceTables.
// ---------------------------------------------------------------------------

// Tests that drive several table interactions incur a full report re-render
// per interaction; under `bun test --coverage` instrumentation that exceeds
// bun's 5s default per-test timeout.
const SLOW_TEST_MS = 20000;

function tableRows(utils, tableId) {
  return [...utils.container.querySelectorAll(
    `table[data-rf-table="${tableId}"] tbody tr`)];
}

function paginationNav(utils, tableId) {
  return utils.container.querySelector(`[data-rf-pagination="${tableId}"]`);
}

function headerCell(utils, tableId, sortKey) {
  return [...utils.container.querySelectorAll(
    `table[data-rf-table="${tableId}"] thead th`)]
    .find(th => th.querySelector(`[data-sort-key="${sortKey}"]`));
}

/**
 * Finds all header cells in a rendered report table, in column order.
 * @param {object} utils - React Testing Library render result.
 * @param {string} tableId - Report table identifier.
 * @returns {Array<HTMLTableCellElement>} Matching table header cells.
 */
function headerCells(utils, tableId) {
  return [...utils.container.querySelectorAll(
    `table[data-rf-table="${tableId}"] thead th`)];
}

async function waitForPage(utils, tableId, statusText) {
  await waitFor(() => {
    expect(paginationNav(utils, tableId)?.textContent ?? '').toContain(statusText);
  });
}

describe('enhanced report tables: pagination', () => {
  test('renders only the first page of large tables with keyboard-operable controls', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();

    expect(tableRows(utils, 'class-relationships').length).toBe(20);
    const nav = paginationNav(utils, 'class-relationships');
    expect(nav.textContent).toContain('Page 1 of 3');
    expect(nav.querySelector('[data-page-dir="prev"]').disabled).toBe(true);
    expect(nav.querySelector('[data-page-dir="next"]').disabled).toBe(false);

    // Small tables stay unpaginated; the 25-row summary paginates too.
    expect(paginationNav(utils, 'package-relationships')).toBeNull();
    expect(tableRows(utils, 'package-relationships').length).toBe(18);
    expect(paginationNav(utils, 'class-cycles-summary').textContent).toContain('Page 1 of 2');
  });

  test('next/previous buttons move between pages and update rows', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    const firstPageFirstCell = tableRows(utils, 'class-relationships')[0].textContent;
    fireEvent.click(paginationNav(utils, 'class-relationships').querySelector('[data-page-dir="next"]'));
    await waitForPage(utils, 'class-relationships', 'Page 2 of 3');
    expect(tableRows(utils, 'class-relationships')[0].textContent).not.toBe(firstPageFirstCell);
    expect(paginationNav(utils, 'class-relationships').querySelector('[data-page-dir="prev"]').disabled).toBe(false);

    fireEvent.click(paginationNav(utils, 'class-relationships').querySelector('[data-page-dir="prev"]'));
    await waitForPage(utils, 'class-relationships', 'Page 1 of 3');
    expect(tableRows(utils, 'class-relationships')[0].textContent).toBe(firstPageFirstCell);
  }, SLOW_TEST_MS);

  test('disabled pagination buttons cannot be activated', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(paginationNav(utils, 'class-relationships').querySelector('[data-page-dir="prev"]'));
    expect(paginationNav(utils, 'class-relationships').textContent).toContain('Page 1 of 3');
  });
});

describe('enhanced report tables: sorting', () => {
  test('initializes every Priority column sorted ascending with a visible up arrow', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();

    // Static tables: sorted by priority asc out of the box (priority 1 first),
    // arrow signalling both the active sort and that headers are sortable.
    for (const tableId of ['class-relationships', 'package-relationships', 'class-cycles-summary']) {
      const th = headerCell(utils, tableId, 'priority');
      expect(th.getAttribute('aria-sort')).toBe('ascending');
      expect(th.querySelector('.rf-sort-indicator').textContent).toBe('▲');
    }
    // Rows are actually sorted: priority 1 first.
    const priorities = tableRows(utils, 'class-relationships')
      .map(row => Number(row.children[1].textContent.trim()));
    expect(priorities[0]).toBe(1);
    expect(priorities[19]).toBe(20);
    // Disharmony tables carry the arrow on their Priority-labelled column.
    const godThs = headerCells(utils, 'disharmony-GOD');
    const godPriority = godThs.find(th => th.querySelector('button')?.textContent.includes('Priority'));
    expect(godPriority.getAttribute('aria-sort')).toBe('ascending');
    expect(godPriority.querySelector('.rf-sort-indicator').textContent).toBe('▲');
    // Tables without a Priority column keep their original order untouched.
    for (const th of headerCells(utils, 'largest-cycle-breakdown')) {
      expect(th.getAttribute('aria-sort')).toBe('none');
    }
  }, SLOW_TEST_MS);

  test('clicking the default-sorted Priority column flips it to descending', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort'))
      .toBe('ascending');
    fireEvent.click(headerCell(utils, 'class-relationships', 'priority').querySelector('button'));
    await waitFor(() => {
      expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort'))
        .toBe('descending');
    });
  }, SLOW_TEST_MS);

  test('clicking Priority flips the default to descending, then back to ascending', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    /**
     * Reads the visible class relationship priorities in their current row order.
     * @returns {number[]} Priorities on the currently rendered page.
     */
    const prioritiesOf = () => tableRows(utils, 'class-relationships')
      .map(row => Number(row.children[1].textContent.trim()));

    fireEvent.click(headerCell(utils, 'class-relationships', 'priority').querySelector('button'));
    await waitFor(() => {
      expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort')).toBe('descending');
    });
    expect(prioritiesOf()).toEqual([...Array(20).keys()].map(i => 47 - i));
    expect(headerCell(utils, 'class-relationships', 'priority')
      .querySelector('.rf-sort-indicator').textContent).toBe('▼');

    fireEvent.click(headerCell(utils, 'class-relationships', 'priority').querySelector('button'));
    await waitFor(() => {
      expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort')).toBe('ascending');
    });
    expect(prioritiesOf()).toEqual([...Array(20).keys()].map(i => i + 1));
    expect(headerCell(utils, 'class-relationships', 'priority')
      .querySelector('.rf-sort-indicator').textContent).toBe('▲');
  }, SLOW_TEST_MS);

  test('applies the sort across the whole dataset and keeps it while paging', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    fireEvent.click(headerCell(utils, 'class-relationships', 'priority').querySelector('button'));
    await waitFor(() => {
      expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort')).toBe('descending');
    });
    fireEvent.click(paginationNav(utils, 'class-relationships').querySelector('[data-page-dir="next"]'));
    await waitForPage(utils, 'class-relationships', 'Page 2 of 3');

    const priorities = tableRows(utils, 'class-relationships')
      .map(row => Number(row.children[1].textContent.trim()));
    expect(priorities[0]).toBe(27);
    expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort')).toBe('descending');
  }, SLOW_TEST_MS);

  test('a different column switches the sort key', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    fireEvent.click(headerCell(utils, 'class-relationships', 'cycleCount').querySelector('button'));
    await waitFor(() => {
      expect(headerCell(utils, 'class-relationships', 'cycleCount').getAttribute('aria-sort')).toBe('ascending');
      expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort')).toBe('none');
    });
    const cycleCounts = tableRows(utils, 'class-relationships')
      .map(row => Number(row.children[2].textContent.trim()));
    expect([...cycleCounts].sort((a, b) => a - b)).toEqual(cycleCounts);
  }, SLOW_TEST_MS);
});

describe('enhanced report tables: search and filter', () => {
  test('filters rows case-insensitively and announces the match count', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    const input = utils.container.querySelector('[data-rf-search="class-relationships"]');
    expect(input).not.toBeNull();
    expect(utils.container.querySelector('label[for="rf-search-class-relationships"]')).not.toBeNull();

    fireEvent.input(input, { target: { value: 'ASSERT' } });
    await waitFor(() => {
      const region = utils.container.querySelector('[data-rf-match="class-relationships"]');
      expect(region.textContent).toContain('5 of 47 rows match');
    });
    expect(tableRows(utils, 'class-relationships').length).toBe(5);
    for (const row of tableRows(utils, 'class-relationships')) {
      expect(row.textContent.toLowerCase()).toContain('assert');
    }
  }, SLOW_TEST_MS);

  test('the clear button restores the full dataset', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    const input = () => utils.container.querySelector('[data-rf-search="class-relationships"]');
    fireEvent.input(input(), { target: { value: 'assert' } });
    await waitFor(() => {
      expect(utils.container.querySelector('[data-rf-match="class-relationships"]').textContent)
        .toContain('5 of 47');
    });

    fireEvent.click(utils.container.querySelector('.rf-search-clear'));
    await waitForPage(utils, 'class-relationships', 'Page 1 of 3');
    expect(tableRows(utils, 'class-relationships').length).toBe(20);
    expect(input().value).toBe('');
  }, SLOW_TEST_MS);

  test('the search input keeps focus and its value across re-renders', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    const input = utils.container.querySelector('[data-rf-search="class-relationships"]');
    input.focus();
    fireEvent.input(input, { target: { value: 'junit' } });
    await waitFor(() => {
      expect(utils.container.querySelector('[data-rf-match="class-relationships"]').textContent)
        .toContain('rows match');
    });
    const refocused = utils.container.querySelector('[data-rf-search="class-relationships"]');
    expect(document.activeElement).toBe(refocused);
    expect(refocused.value).toBe('junit');
  }, SLOW_TEST_MS);
});

describe('enhanced report tables: stateful widgets survive interactions', () => {
  test('table interactions must not rebuild charts or WASM graphs', async () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const parsed = [];
    window.Vizdom = {
      DotParser: class {
        parse() {
          parsed.push(true);
          return {
            to_directed: () => ({
              layout: () => ({
                to_svg: () => ({ to_string: () => '<svg xmlns="http://www.w3.org/2000/svg" class="fullscreen-svg"><g/></svg>' })
              })
            })
          };
        }
      }
    };
    markWidgetReady('chart');
    markWidgetReady('vizdom');
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    expect(created.length).toBeGreaterThan(0);
    expect(parsed.length).toBeGreaterThan(0);
    const liveCanvas = utils.container.querySelector('canvas#chart_GOD');
    const liveGraph = utils.container.querySelector('#classGraph');
    const chartCount = created.length;
    const parseCount = parsed.length;

    // A table interaction re-renders the report but must graft the live
    // widget nodes back instead of re-running the chart/graph pipeline.
    fireEvent.click(paginationNav(utils, 'class-relationships').querySelector('[data-page-dir="next"]'));
    await waitForPage(utils, 'class-relationships', 'Page 2 of 3');

    expect(created.length).toBe(chartCount);
    expect(parsed.length).toBe(parseCount);
    expect(utils.container.querySelector('canvas#chart_GOD')).toBe(liveCanvas);
    expect(utils.container.querySelector('#classGraph')).toBe(liveGraph);
    expect(utils.container.querySelector('#classGraph svg')).not.toBeNull();
  }, SLOW_TEST_MS);

  test('popup buttons keep working after a table interaction re-render', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    fireEvent.click(paginationNav(utils, 'class-relationships').querySelector('[data-page-dir="next"]'));
    await waitForPage(utils, 'class-relationships', 'Page 2 of 3');

    // Popup buttons were recreated with the DOM; handlers must be re-bound.
    const popupButton = utils.container.querySelector('[data-popup-2d]');
    expect(popupButton).not.toBeNull();
    fireEvent.click(popupButton);
    expect(document.getElementById('overlay').style.display).toBe('block');
    hideAllPopups();
  }, SLOW_TEST_MS);

  test('a payload change destroys the previous charts before the loading markup and re-creates them', async () => {
    // Every Chart.js construction/teardown, in order, so the test can pin
    // that the old instances are released before the fetch effect clears
    // the payload (loading placeholder) and before the replacement render
    // builds fresh charts on the new canvases.
    const events = [];
    const instances = [];
    window.Chart = function () {
      const chart = {
        destroyed: false,
        update() {},
        destroy() {
          chart.destroyed = true;
          const canvas = document.querySelector('canvas#chart_GOD');
          events.push(canvas && canvas.isConnected ? 'destroy:attached' : 'destroy:detached');
        }
      };
      instances.push(chart);
      events.push('create');
      return chart;
    };
    markWidgetReady('chart');
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const firstCanvas = utils.container.querySelector('canvas#chart_GOD');
    const firstRenderCreates = instances.length;
    expect(firstRenderCreates).toBeGreaterThan(0);

    // Switching branches re-runs the fetch effect: it must release the old
    // Chart.js instances (they would otherwise outlive their removed
    // canvases) before the loading placeholder replaces the report markup,
    // and the fresh render then builds new charts for the new canvases.
    utils.rerender(_jsx(ReportView, {
      username: 'junit-team',
      repository: 'junit4',
      branch: 'develop'
    }));
    // The rerender passes through loading/graft phases that reuse or drop
    // the old canvas node; the destroys happen up front at the fetch
    // cycle's start, so wait on them and then on the fresh render.
    await waitFor(() => {
      expect(events.filter(e => e !== 'create').length).toBe(firstRenderCreates);
    });
    await waitFor(() => {
      expect(instances.length).toBe(2 * firstRenderCreates);
    });
    expect(utils.container.querySelector('canvas#chart_GOD')).not.toBe(firstCanvas);

    expect(instances.slice(0, firstRenderCreates).every(c => c.destroyed)).toBe(true);
    // Destroyed while the canvases were still attached: before the loading
    // markup swap, not after the report markup was thrown away.
    const destroys = events.filter(e => e !== 'create');
    expect(destroys.every(e => e === 'destroy:attached')).toBe(true);
    expect(events).not.toContain('destroy:detached');
    // ...and all destroys precede every replacement construction.
    expect(events.findIndex(e => e !== 'create')).toBeLessThan(events.lastIndexOf('create'));
    // enhanceReport still builds charts for the replacement canvases.
    expect(instances.length).toBe(2 * firstRenderCreates);
  }, SLOW_TEST_MS);

  test('unmounting the report destroys its live charts', async () => {
    const instances = [];
    window.Chart = function () {
      const chart = {
        destroyed: false,
        update() {},
        destroy() { chart.destroyed = true; }
      };
      instances.push(chart);
      return chart;
    };
    markWidgetReady('chart');
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    expect(instances.length).toBeGreaterThan(0);
    expect(instances.every(c => c.destroyed)).toBe(false);

    // The fetch effect's cleanup aborts the in-flight request; it must
    // release the report's Chart.js instances as well, since the canvases
    // go away with the unmounted container.
    utils.unmount();
    expect(instances.every(c => c.destroyed)).toBe(true);
  });

  test('unmounting the report disposes its live popup renderers', async () => {
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    window.graphology = { Graph: class { nodes() { return []; } forEachNeighbor() {} setNodeAttribute() {} } };
    const killed = [];
    window.Sigma = function () {
      return { on() {}, setSetting() {}, scheduleRefresh() {}, getSetting: () => undefined, kill: () => killed.push(true) };
    };
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    window.showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    expect(killed).toHaveLength(0);

    // The fetch effect's cleanup releases the report's popup graph state
    // alongside the aborted request when the report unmounts.
    utils.unmount();
    expect(killed).toHaveLength(1);
  });

  test('a refetch destroys the previous charts up front, even if it never delivers a payload', async () => {
    const instances = [];
    window.Chart = function () {
      const chart = {
        destroyed: false,
        update() {},
        destroy() { chart.destroyed = true; }
      };
      instances.push(chart);
      return chart;
    };
    markWidgetReady('chart');
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    expect(instances.length).toBeGreaterThan(0);
    expect(instances.every(c => c.destroyed)).toBe(false);

    // A branch switch whose fetch never resolves: the old Chart.js
    // instances must be released when the fetch cycle starts — before the
    // payload is cleared and the loading markup replaces the report — not
    // wait for a replacement payload that may never arrive.
    mockFetch.mockImplementation(() => new Promise(() => {}));
    utils.rerender(_jsx(ReportView, {
      username: 'junit-team',
      repository: 'junit4',
      branch: 'develop'
    }));
    expect(instances.every(c => c.destroyed)).toBe(true);
  });
});

async function hideAllPopups() {
  const { hidePopup } = await import('../../lib/report-view.js');
  hidePopup();
}

describe('enhanced report tables: CSV export', () => {
  test('downloads the full dataset in the current sort order as CSV', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    const blobs = [];
    globalThis.URL.createObjectURL = mock(blob => { blobs.push(blob); return 'blob:test'; });
    globalThis.URL.revokeObjectURL = mock(() => {});

    // Sort by priority descending so the export order is observable.
    fireEvent.click(headerCell(utils, 'class-relationships', 'priority').querySelector('button'));
    await waitFor(() => {
      expect(headerCell(utils, 'class-relationships', 'priority').getAttribute('aria-sort')).toBe('descending');
    });

    fireEvent.click(utils.container.querySelector('[data-rf-export="class-relationships"]'));
    expect(blobs.length).toBe(1);

    const csv = await blobs[0].text();
    const lines = csv.split('\n');
    expect(lines[0]).toBe('Class Relationship,Priority,In Class Cycles,Relationship Strength,Also Removes Pkg Cycle Relationship,In Package Cycles');
    // Full dataset regardless of pagination: header + all 47 rows.
    expect(lines.length).toBe(48);
    // First exported row matches the first displayed row (sorted desc).
    const firstCellText = tableRows(utils, 'class-relationships')[0].children[0].textContent.trim();
    expect(lines[1].startsWith(firstCellText.startsWith('Assert') ? 'Assert' : lines[1])).toBe(true);
    const visiblePriorities = tableRows(utils, 'class-relationships')
      .map(row => Number(row.children[1].textContent.trim()));
    const exportedPriorities = lines.slice(1).map(line => Number(line.split(',')[1]));
    expect(exportedPriorities.slice(0, visiblePriorities.length)).toEqual(visiblePriorities);

    delete globalThis.URL.createObjectURL;
    delete globalThis.URL.revokeObjectURL;
  }, SLOW_TEST_MS);

  test('export buttons carry descriptive aria-labels', async () => {
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const button = utils.container.querySelector('[data-rf-export="class-relationships"]');
    expect(button.getAttribute('aria-label')).toContain('CSV');
    expect(button.getAttribute('aria-label')).toContain('class');
  });
});

describe('enhanced report tables: copy cell content', () => {
  test('clicking a cell copies its text and shows a toast that auto-dismisses', async () => {
    navigator.clipboard = { writeText: mock(() => Promise.resolve()) };
    respondJsonFor(sampleJson);
    const utils = await renderReport({ toastDurationMs: 60 });
    const { fireEvent, act } = await import('@testing-library/react');

    const cell = utils.container.querySelector(
      'table[data-rf-table="class-relationships"] tbody td');
    const expected = cell.textContent.trim();
    fireEvent.click(cell);

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expected);
    });
    const toastRegion = document.querySelector('.rf-toast-region');
    expect(toastRegion.getAttribute('role')).toBe('status');
    await waitFor(() => {
      expect(toastRegion.textContent).toContain(`Copied ${expected}`);
    });

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
    expect(toastRegion.textContent).not.toContain('Copied');
    delete navigator.clipboard;
  });

  test('Enter or Space on a focused cell copies it', async () => {
    navigator.clipboard = { writeText: mock(() => Promise.resolve()) };
    respondJsonFor(sampleJson);
    const utils = await renderReport();
    const { fireEvent } = await import('@testing-library/react');

    const cells = utils.container.querySelectorAll(
      'table[data-rf-table="class-relationships"] tbody td');
    expect(cells[0].getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(cells[0], { key: 'Enter' });
    fireEvent.keyDown(cells[1], { key: ' ' });
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2);
    });
    delete navigator.clipboard;
  });

  test('reports failure when copying is impossible', async () => {
    delete navigator.clipboard;
    respondJsonFor(sampleJson);
    const utils = await renderReport({ toastDurationMs: 200 });
    const { fireEvent } = await import('@testing-library/react');

    const cell = utils.container.querySelector(
      'table[data-rf-table="class-relationships"] tbody td');
    fireEvent.click(cell);
    await waitFor(() => {
      expect(document.querySelector('.rf-toast-region').textContent)
        .toContain('Could not copy');
    });
  });
});
