// Widget readiness registry. CDN widgets are loaded via next/script
// (classic scripts) and module bridges in public/widgets/ (vizdom WASM,
// force-graph + sprite labels). Each loader reports completion through
// window.__rfMarkWidgetReady so ReportView can gate widget-dependent
// enhancements on readiness instead of racing script evaluation order.

const readyWidgets = new Set();
const pendingCallbacks = new Map(); // name -> callback[]
const failedWidgets = new Set();
const pendingFailureCallbacks = new Map(); // normalized name -> callback[]

// Runtime globals a widget's bridge/library materializes once it is actually
// usable, keyed by normalized widget name. The vizdom bridge assigns
// window.Vizdom once the WASM finishes initializing and the CDN scripts assign
// their globals on evaluation; the bridges then notify this registry through
// window.__rfMarkWidgetReady. A mark can still be lost, though: an idle-time
// warm-up on a directory page (components/report-warmup.jsx) loads the vizdom
// bridge before any report page bundle exists, so the mark fires into a
// registry this page never sees, and a client-side navigation to a report
// reuses the already-materialized module (the browser module map does not
// re-run it). Readiness is therefore also decidable from the materialized
// global itself, so a widget whose runtime already exists is ready even
// without a mark landing in this page.
const WIDGET_RUNTIME_GLOBALS = {
    chart: 'Chart',
    vizdom: 'Vizdom',
    'svg-pan-zoom': 'svgPanZoom',
    sigma: 'Sigma',
    graphology: 'graphology',
    'graphlib-dot': 'graphlibDot',
    '3d-force-graph': 'ForceGraph3D',
    'three-spritetext': 'SpriteText'
};

const WIDGET_LABELS = {
  chart: 'charts',
  'svg-pan-zoom': 'graph zoom controls',
  sigma: '2D graph popups',
  graphology: '2D graph popups',
  'graphlib-dot': 'graph popups',
  vizdom: 'SVG graphs',
  '3d-force-graph': '3D graph popups',
  'three-spritetext': '3D graph labels'
};

function normalizeWidgetKey(name) {
  return String(name || '').trim().toLowerCase();
}

/** Returns the runtime global name a widget materializes, or null if unknown. */
function widgetGlobalName(name) {
    const key = normalizeWidgetKey(name);
    return Object.prototype.hasOwnProperty.call(WIDGET_RUNTIME_GLOBALS, key)
        ? WIDGET_RUNTIME_GLOBALS[key]
        : null;
}

function installGlobalBridge() {
  if (typeof window === 'undefined') return;
  if (typeof window.__rfMarkWidgetReady !== 'function') {
    window.__rfMarkWidgetReady = name => markWidgetReady(name);
  }
  if (typeof window.__rfAnnounceWidgetFailure !== 'function') {
    window.__rfAnnounceWidgetFailure = name => announceWidgetFailure(name);
  }
}

// Install the browser-global bridge as soon as the registry module exists, so
// marks fired before any report page has mounted (an idle-time warm-up on a
// directory page) reach this registry — client-side navigations to report
// pages share this module instance.
installGlobalBridge();

// Register a callback fired once the named widget is ready. If the widget
// is already ready the callback runs synchronously. Returns an unsubscribe
// function that removes a still-pending callback.
export function onWidgetReady(name, callback) {
  installGlobalBridge();
  const key = normalizeWidgetKey(name);
  if (!key) return () => {};
  if (isWidgetReady(key)) {
    callback();
    return () => {};
  }
  const callbacks = pendingCallbacks.get(key) || [];
  callbacks.push(callback);
  pendingCallbacks.set(key, callbacks);
  let subscribed = true;
  return () => {
    if (!subscribed || pendingCallbacks.get(key) !== callbacks) return;
    subscribed = false;
    callbacks.splice(callbacks.indexOf(callback), 1);
    if (callbacks.length === 0) pendingCallbacks.delete(key);
  };
}

// Mark a widget as ready and flush its pending callbacks. Subsequent marks
// for the same widget are ignored.
export function markWidgetReady(name) {
  installGlobalBridge();
  const key = normalizeWidgetKey(name);
  if (!key) return;
  const failureRemoved = failedWidgets.delete(key);
  if (failureRemoved && typeof document !== 'undefined') {
    document.querySelectorAll('[data-rf-widget-notice]').forEach(notice => {
      if (notice.getAttribute('data-rf-widget-notice') === key) notice.remove();
    });
  }
  if (readyWidgets.has(key)) return;
  readyWidgets.add(key);
  const callbacks = pendingCallbacks.get(key);
  pendingCallbacks.delete(key);
  callbacks?.forEach(callback => callback());
}

// Next.js can call onLoad for a cached script even after its first load failed.
export function handleClassicWidgetLoad(name) {
  const globalName = widgetGlobalName(name);
  if (globalName && typeof window !== 'undefined' && window[globalName]) {
    markWidgetReady(name);
  } else {
    announceWidgetFailure(name);
  }
}

export function isWidgetReady(name) {
  const key = normalizeWidgetKey(name);
  if (readyWidgets.has(key)) return true;
  const globalName = widgetGlobalName(key);
  if (globalName && typeof window !== 'undefined' && window[globalName]) return true;
  return false;
}

/** Adds one polite, visible notice when an optional report widget fails. */
export function announceWidgetFailure(name) {
  const key = normalizeWidgetKey(name);
  if (!key) return;
  if (!failedWidgets.has(key)) {
    failedWidgets.add(key);
    // Ordinary readiness listeners are allowed to stay pending until the
    // widget resolves ready or they unsubscribe explicitly. Only the waiters
    // created by waitForWidget are tracked in pendingFailureCallbacks and must
    // be cleared here.
    const callbacks = pendingFailureCallbacks.get(key);
    pendingFailureCallbacks.delete(key);
    callbacks?.forEach(callback => callback());
  }
  return renderWidgetFailureNotice(key);
}

function renderWidgetFailureNotice(key, root) {
  if (typeof document === 'undefined') return;
  const scope = root || document;
  const selector = '[data-rf-widget-status]';
  const host = scope.matches?.(selector) ? scope : scope.querySelector(selector);
  if (!host) return;
  const existing = [...host.querySelectorAll('[data-rf-widget-notice]')]
    .find(notice => notice.getAttribute('data-rf-widget-notice') === key);
  if (existing) return existing;

  const notice = document.createElement('p');
  notice.className = 'rf-widget-notice';
  notice.setAttribute('data-rf-widget-notice', key);
  host.appendChild(notice);
  notice.textContent = `The ${WIDGET_LABELS[key] || 'interactive report'} could not load; report data and tables remain available.`;
  return notice;
}

/** Re-renders failures that arrived before the report template replaced its loading state. */
export function renderWidgetFailures(root) {
  if (typeof document === 'undefined') return;
  for (const key of failedWidgets) renderWidgetFailureNotice(key, root);
}

// Wait until a widget is ready (or settles as failed). Returns a promise
// that resolves with `true` when ready and `false` on failure or timeout.
export function waitForWidget(name, { timeoutMs = 5000 } = {}) {
  installGlobalBridge();
  if (isWidgetReady(name)) return Promise.resolve(true);
  const key = String(name || '').trim().toLowerCase();
  if (failedWidgets.has(key)) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    let readyUnsubscribe = () => {};
    let failureUnsubscribe = () => {};
    const finish = ready => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      readyUnsubscribe();
      failureUnsubscribe();
      resolve(ready);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    readyUnsubscribe = onWidgetReady(name, () => finish(true));
    if (settled) readyUnsubscribe();
    const fail = () => finish(false);
    const callbacks = pendingFailureCallbacks.get(key) || [];
    callbacks.push(fail);
    pendingFailureCallbacks.set(key, callbacks);
    failureUnsubscribe = () => {
      const current = pendingFailureCallbacks.get(key);
      if (!current) return;
      const index = current.findIndex(callback => callback === fail);
      if (index >= 0) current.splice(index, 1);
      if (current.length === 0) pendingFailureCallbacks.delete(key);
    };
    if (settled) failureUnsubscribe();
  });
}

// Test hook: clear all readiness state.
export function resetWidgetRegistry() {
  installGlobalBridge();
  readyWidgets.clear();
  pendingCallbacks.clear();
  failedWidgets.clear();
  pendingFailureCallbacks.clear();
  if (typeof window !== 'undefined') {
    for (const globalName of new Set(Object.values(WIDGET_RUNTIME_GLOBALS))) {
      delete window[globalName];
    }
  }
}
