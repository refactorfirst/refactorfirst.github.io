// Widget readiness registry used by ReportView to coordinate CDN widgets
// (next/script onLoad handlers + public/widgets/* module bridges).
import { describe, it, expect, beforeEach, spyOn } from 'bun:test';
import {
  onWidgetReady,
  markWidgetReady,
  handleClassicWidgetLoad,
  isWidgetReady,
  resetWidgetRegistry,
  announceWidgetFailure,
  waitForWidget,
  renderWidgetFailures
} from '../../lib/widget-loader.js';

describe('widget-loader', () => {
  beforeEach(() => {
    resetWidgetRegistry();
    // Readiness may also resolve from a materialized widget global (the idle
    // warm-up case); keep every probed global clean so each test starts from
    // the same unready baseline regardless of file execution order.
    delete window.Vizdom;
    delete window.Chart;
  });

  it('fires callbacks registered before the mark', () => {
    const calls = [];
    onWidgetReady('Chart', () => calls.push('a'));
    onWidgetReady('Chart', () => calls.push('b'));
    markWidgetReady('Chart');
    expect(calls).toEqual(['a', 'b']);
  });

  it('invokes callbacks registered after the mark immediately', () => {
    markWidgetReady('vizdom');
    const calls = [];
    const unsubscribe = onWidgetReady('vizdom', () => calls.push('late'));
    expect(calls).toEqual(['late']);
    expect(unsubscribe).toBeTypeOf('function');
    unsubscribe();
    expect(calls).toEqual(['late']);
  });

  it('unsubscribes only the cancelled callback and tolerates repeated cleanup', () => {
    const calls = [];
    const unsubscribe = onWidgetReady('chart', () => calls.push('cancelled'));
    onWidgetReady('chart', () => calls.push('active'));
    unsubscribe();
    unsubscribe();
    markWidgetReady('chart');
    unsubscribe();
    expect(calls).toEqual(['active']);
  });

  it('allows a fresh registration after the last pending callback is removed', () => {
    const calls = [];
    const unsubscribe = onWidgetReady('chart', () => calls.push('cancelled'));
    unsubscribe();
    onWidgetReady('chart', () => calls.push('fresh'));
    unsubscribe();
    markWidgetReady('chart');
    expect(calls).toEqual(['fresh']);
  });

  it('tracks readiness state per widget', () => {
    expect(isWidgetReady('Chart')).toBe(false);
    markWidgetReady('Chart');
    expect(isWidgetReady('Chart')).toBe(true);
    expect(isWidgetReady('vizdom')).toBe(false);
  });

  it('treats an already-materialized bridge global as ready', () => {
    // The idle warm-up on a directory page can materialize a bridge module
    // (window.Vizdom after the WASM initializes) before the widget registry
    // has ever been instantiated on that page — so the mark that follows is
    // lost, and a later report page must still recognize the widget as
    // ready from the materialized global alone.
    expect(isWidgetReady('vizdom')).toBe(false);
    window.Vizdom = { DotParser: class {} };
    expect(isWidgetReady('vizdom')).toBe(true);
    // No mark reached this registry (idle warm-up fired into a lost one), so a
    // fresh registration against the materialized global must fire immediately.
    const calls = [];
    const unsubscribe = onWidgetReady('vizdom', () => calls.push('synced'));
    expect(calls).toEqual(['synced']);
    expect(unsubscribe).toBeTypeOf('function');
    unsubscribe();
    delete window.Vizdom;
    expect(isWidgetReady('vizdom')).toBe(false);
  });

  it('treats an already-materialized CDN global as ready', () => {
    expect(isWidgetReady('chart')).toBe(false);
    window.Chart = function Chart() {};
    expect(isWidgetReady('chart')).toBe(true);
    expect(isWidgetReady('Chart')).toBe(true);
    delete window.Chart;
    expect(isWidgetReady('chart')).toBe(false);
  });

  it('marks a widget only once (duplicate marks are ignored)', () => {
    const calls = [];
    onWidgetReady('sigma', () => calls.push(1));
    markWidgetReady('sigma');
    markWidgetReady('sigma');
    expect(calls).toEqual([1]);
  });

  it('resetWidgetRegistry clears state for tests', () => {
    markWidgetReady('Chart');
    resetWidgetRegistry();
    expect(isWidgetReady('Chart')).toBe(false);
  });

  it('announces widget failures accessibly and avoids duplicate notices', () => {
    document.body.innerHTML = '<div data-rf-widget-status role="status" aria-live="polite"></div>';
    const status = document.querySelector('[role="status"]');
    expect(status.textContent).toBe('');

    announceWidgetFailure('chart');
    announceWidgetFailure('chart');

    const notices = status.querySelectorAll('.rf-widget-notice');
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toContain('charts could not load');
    expect(notices[0].textContent).toContain('report data and tables remain available');
  });

  it('keeps a classic script failure until the runtime global exists', () => {
    document.body.innerHTML = '<div data-rf-widget-status role="status" aria-live="polite"></div>';
    const status = document.querySelector('[data-rf-widget-status]');
    announceWidgetFailure('chart');
    handleClassicWidgetLoad('chart');
    expect(isWidgetReady('chart')).toBe(false);
    expect(status.textContent).toContain('charts could not load');

    window.Chart = function Chart() {};
    handleClassicWidgetLoad('chart');
    expect(isWidgetReady('chart')).toBe(true);
    expect(status.textContent).toBe('');
  });

  it('removes a matching failure notice when the widget becomes ready', () => {
    document.body.innerHTML = '<div id="report-container"><div class="rf-report">'
      + '<p data-rf-widget-notice="chart">chart failed</p>'
      + '<p data-rf-widget-notice="vizdom">vizdom failed</p>'
      + '</div></div>';

    announceWidgetFailure('chart');
    markWidgetReady('Chart');

    expect(document.querySelector('[data-rf-widget-notice="chart"]')).toBeNull();
    expect(document.querySelector('[data-rf-widget-notice="vizdom"]')).not.toBeNull();
  });

  it('keeps readiness callbacks alive across a recorded failure', () => {
    const calls = [];
    const unsubscribe = onWidgetReady('chart', () => calls.push('ready'));

    announceWidgetFailure('chart');
    expect(calls).toEqual([]);

    markWidgetReady('chart');
    expect(calls).toEqual(['ready']);
    unsubscribe();
  });

  it('fires a ready callback when registration occurs while the widget is in a failed state', () => {
    const calls = [];
    announceWidgetFailure('chart');

    const unsubscribe = onWidgetReady('chart', () => calls.push('recovered'));
    expect(calls).toEqual([]);

    markWidgetReady('chart');
    expect(calls).toEqual(['recovered']);
    unsubscribe();
  });

  it('still fires a ready callback when a failed widget is already materialized', () => {
    const calls = [];
    announceWidgetFailure('chart');
    window.Chart = function Chart() {};

    onWidgetReady('chart', () => calls.push('ready'));
    expect(calls).toEqual(['ready']);
  });

  it('settles widget waiters when a widget fails', async () => {
    const timer = spyOn(globalThis, 'setTimeout').mockImplementation(() => 0);
    try {
      const results = [];
      waitForWidget('3d-force-graph', { timeoutMs: 1000 }).then(result => results.push(result));
      await Promise.resolve();
      expect(results).toEqual([]);
      announceWidgetFailure('3d-force-graph');
      await Promise.resolve();
      expect(results).toEqual([false]);
    } finally {
      timer.mockRestore();
    }
  });

  it('replays a widget failure notice after the report is rendered', () => {
    document.body.innerHTML = '<div id="report-container"><p>Loading</p></div>';
    announceWidgetFailure('chart');
    const root = document.getElementById('report-container');
    root.innerHTML = '<div class="rf-report"></div><div data-rf-widget-status role="status" aria-live="polite"></div>';

    renderWidgetFailures(root);

    expect(root.querySelector('[role="status"]').textContent).toContain('charts could not load');
  });
});
