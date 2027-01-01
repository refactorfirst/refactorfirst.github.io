import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  exposeGraphDots,
  initBubbleChart,
  initDisharmonyCharts,
  initWasmGraphs,
  showPopup,
  createForceGraph,
  hidePopup,
  bindPopupHandlers,
  bindSectionNavLinks,
  scrollToSectionHash,
  enhanceReport,
  resolveLegendTextColor,
  bindThemeChartRedraw,
  bindSigmaHoverHighlight,
  GRAPH_HOVER_ACCENTS,
  destroyBubbleCharts,
  destroyPopupGraphState,
  statefulElementIds,
  stashStatefulDom,
  graftStatefulDom
} from '../../lib/report-view.js';
import { hierarchyToDot, packageHierarchyToDot } from '../../lib/hierarchy-dot.js';
import { resetWidgetRegistry } from '../../lib/widget-loader.js';

// Theme radios as rendered by components/theme-toggle.jsx in app/layout.jsx.
// The palette switch itself is pure CSS; these tests only pin what the
// canvas-drawn chart legend resolves from the radio state.
function installThemeRadios(mode, osPrefersDark) {
  document.body.innerHTML = `
    <input type="radio" name="rf-theme" id="rf-theme-light" ${mode === 'light' ? 'checked' : ''}>
    <input type="radio" name="rf-theme" id="rf-theme-dark" ${mode === 'dark' ? 'checked' : ''}>
    <input type="radio" name="rf-theme" id="rf-theme-system" ${mode === 'system' ? 'checked' : ''}>
    <canvas id="chart_GOD"></canvas>`;
  if (osPrefersDark === undefined) {
    delete window.matchMedia; // jsdom default: no media queries at all
  } else {
    window.matchMedia = () => ({ matches: osPrefersDark, addEventListener() {} });
  }
}

// WCAG relative luminance + contrast ratio (www.w3.org/TR/WCAG22/#dfn-contrast-ratio).
function relLuminance(r, g, b) {
  const lin = c => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastAgainst(hex, background) {
  const channels = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!channels) return 0;
  const [r, g, b] = [1, 2, 3].map(i => parseInt(channels[i], 16));
  const fg = relLuminance(r, g, b);
  const bg = relLuminance(...background);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

// --bg-color per palette in app/globals.css: the transparent chart canvas
// sits directly on the page background.
const LIGHT_BG = [0xff, 0xff, 0xff];
const DARK_BG = [0x10, 0x16, 0x1d];

// U+27F6 LONG RIGHTWARDS ARROW: suffix for every chart axis title.
const LONG_ARROW = '\u27F6';

// Minimal hierarchy payloads mirroring the refactor-first.json graph contract
// (classMap/packageMap/largestCycle `.hierarchy`). The exact synthesized DOT
// is pinned byte-for-byte in hierarchy-dot.test.js; these fixtures only need
// realistic shapes, so expectations here derive from hierarchyToDot.
const classHierarchy = {
  packages: [{
    name: 'c', id: 'cluster_c', nodeId: null, renderAsNode: false, needsBreakUp: false,
    children: [], classes: [
      { fqn: 'c.A', id: 'A', label: 'A', path: '', markedForRemoval: false },
      { fqn: 'c.B', id: 'B', label: 'B', path: '', markedForRemoval: false }
    ]
  }],
  edges: [{ source: 'A', target: 'B', weight: 1, markedForRemoval: false }]
};

const packageHierarchy = {
  packages: [{
    name: 'p', id: 'cluster_p', nodeId: null, renderAsNode: false, needsBreakUp: false,
    children: [
      { name: 'p.p1', id: 'cluster_p1', nodeId: 'package_p1', renderAsNode: true, needsBreakUp: false, children: [], classes: [] },
      { name: 'p.p2', id: 'cluster_p2', nodeId: 'package_p2', renderAsNode: true, needsBreakUp: false, children: [], classes: [] }
    ], classes: []
  }],
  edges: [{ source: 'package_p1', target: 'package_p2', weight: 2, markedForRemoval: false }]
};

const cycleHierarchy = {
  packages: [{
    name: 'z', id: 'cluster_z', nodeId: null, renderAsNode: false, needsBreakUp: false,
    children: [], classes: [
      { fqn: 'z.X', id: 'X', label: 'X', path: '', markedForRemoval: false },
      { fqn: 'z.Y', id: 'Y', label: 'Y', path: '', markedForRemoval: false }
    ]
  }],
  edges: [{ source: 'X', target: 'Y', weight: 3, markedForRemoval: true }]
};

const replacementHierarchy = {
  packages: [{
    name: 'n', id: 'cluster_n', nodeId: null, renderAsNode: false, needsBreakUp: false,
    children: [], classes: [
      { fqn: 'n.C', id: 'C', label: 'C', path: '', markedForRemoval: false },
      { fqn: 'n.D', id: 'D', label: 'D', path: '', markedForRemoval: false }
    ]
  }],
  edges: [{ source: 'C', target: 'D', weight: 9, markedForRemoval: false }]
};

// The DOT each hierarchy renders per palette: light keeps vizdom's default
// black edge labels; dark bakes the muted label color in at synthesis time.
const lightDot = hierarchy => hierarchyToDot(hierarchy);
const darkDot = hierarchy => hierarchyToDot(hierarchy, { edgeFontColor: '#9fb0c0' });
// The package graph renders the flat ellipse DOT through vizdom, like the
// class and cycle maps.
const lightPackageDot = hierarchy => packageHierarchyToDot(hierarchy);
const darkPackageDot = hierarchy => packageHierarchyToDot(hierarchy, { edgeFontColor: '#9fb0c0' });

describe('exposeGraphDots', () => {
  it('exposes synthesized class, package and cycle DOT as window globals', () => {
    // Pin the light palette so the expectation is deterministic even when a
    // previous test left a matchMedia stub behind.
    installThemeRadios('light');
    exposeGraphDots({
      classMap: { hierarchy: classHierarchy },
      packageMap: { hierarchy: packageHierarchy, hasEdges: true },
      classCycles: { largestCycle: { cycleIdentifier: 'cycle0', hierarchy: cycleHierarchy } }
    });
    expect(window.classGraph_dot).toBe(lightDot(classHierarchy));
    expect(window.packageGraph_dot).toBe(lightPackageDot(packageHierarchy));
    expect(window.cycle0_dot).toBe(lightDot(cycleHierarchy));
  });

  it('tolerates missing graph sections', () => {
    delete window.classGraph_dot;
    expect(() => exposeGraphDots({})).not.toThrow();
    expect(window.classGraph_dot).toBeUndefined();
  });

  it('falls back to the report-provided classMap.dot when no hierarchy exists', () => {
    installThemeRadios('light');
    delete window.classGraph_dot;
    // Older RefactorFirst reports carry only the raw classMap.dot string
    // (no hierarchy to synthesize from); the popups parse it directly.
    const legacyDot = 'strict digraph legacy { A; B; A -> B; }';
    exposeGraphDots({ classMap: { dot: legacyDot } });
    expect(window.classGraph_dot).toBe(legacyDot);
  });

  it('prefers the synthesized hierarchy DOT over a legacy classMap.dot', () => {
    installThemeRadios('light');
    delete window.classGraph_dot;
    exposeGraphDots({ classMap: { hierarchy: classHierarchy, dot: 'strict digraph legacy { L; }' } });
    expect(window.classGraph_dot).toBe(lightDot(classHierarchy));
  });

  it('clears a previous report’s class graph DOT when the current report has none', () => {
    installThemeRadios('light');
    // A report with a class map leaves its synthesized DOT on window...
    exposeGraphDots({ classMap: { hierarchy: classHierarchy } });
    expect(window.classGraph_dot).toBe(lightDot(classHierarchy));
    // ...so the next report without class graph data must drop it, or its
    // popup would silently render the previous report's graph.
    exposeGraphDots({});
    expect(window.classGraph_dot).toBeUndefined();
  });

  it('skips the package map popup DOT when the report has no package edges', () => {
    installThemeRadios('light');
    delete window.packageGraph_dot;
    exposeGraphDots({ packageMap: { hierarchy: packageHierarchy, hasEdges: false } });
    expect(window.packageGraph_dot).toBeUndefined();
  });
});

describe('initBubbleChart', () => {
  beforeEach(() => {
    document.body.innerHTML = '<canvas id="chart_GOD"></canvas>';
    delete window.Chart;
  });

  it('does nothing when Chart.js is unavailable', () => {
    const canvas = document.getElementById('chart_GOD');
    expect(() => initBubbleChart(canvas, 'God Classes', { bubbles: [] })).not.toThrow();
  });

  it('creates a bubble chart with priority-ranked dataset', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', {
      xaxisLabel: 'Effort to refactor',
      yaxisLabel: 'Relative churn (impact)',
      bubbles: [{ x: 1, y: 2, r: 24, label: 'Foo.java', priority: 1, color: 'red', borderColor: 'darkred' }]
    });
    expect(created.length).toBe(1);
    const config = created[0];
    expect(config.type).toBe('bubble');
    expect(config.data.datasets[0].data[0].x).toBe(1);
    expect(config.data.datasets[0].data[0].raw.label).toBe('Foo.java');
    expect(config.options.scales.x.title.text).toBe(`Effort to refactor ${LONG_ARROW}`);
    expect(config.options.scales.y.title.text).toBe(`Relative churn (impact) ${LONG_ARROW}`);
  });

  it('does not toggle datasets when a legend item is clicked', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    const onClick = created[0].options.plugins.legend.onClick;
    expect(onClick).toBeTypeOf('function');
    expect(onClick()).toBeUndefined();
  });

  it('suffixes fallback axis titles with the long arrow too', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', { bubbles: [] });
    expect(created[0].options.scales.x.title.text)
      .toBe(`Effort to refactor ${LONG_ARROW}`);
    expect(created[0].options.scales.y.title.text)
      .toBe(`Relative churn (impact) ${LONG_ARROW}`);
  });

  it('renders axis titles in a theme-resolved color with >= 4.5:1 contrast', () => {
    for (const [mode, background] of [['light', LIGHT_BG], ['dark', DARK_BG]]) {
      installThemeRadios(mode);
      const created = [];
      window.Chart = function (ctx, config) { created.push(config); };
      const canvas = document.getElementById('chart_GOD');
      initBubbleChart(canvas, 'God Classes', {
        xaxisLabel: 'Effort to refactor',
        yaxisLabel: 'Relative churn (impact)',
        bubbles: []
      });
      for (const axisName of ['x', 'y']) {
        const title = created[0].options.scales[axisName].title;
        // Scriptable option: re-resolved on every chart.update(), so the
        // theme-change redraw keeps the axis color in sync like the legend.
        expect(title.color).toBeTypeOf('function');
        expect(title.color()).toBe(resolveLegendTextColor());
        expect(contrastAgainst(title.color(), background)).toBeGreaterThanOrEqual(4.5);
      }
    }
    delete window.Chart;
  });

  it('constructs the bubble source urls from the report repoUrl and the bubble paths', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [
        { x: 1, y: 1, r: 24, label: 'Foo.java', path: 'src/main/java/Foo.java' },
        {
          x: 2, y: 2, r: 20, label: 'Both.java', path: 'src/main/java/Both.java',
          url: 'https://legacy.example/Both.java'
        },
        { x: 3, y: 3, r: 16, label: 'Legacy.java', url: 'https://legacy.example/Legacy.java' },
        { x: 4, y: 4, r: 12, label: 'Bar.java' }
      ]
    }, 'https://github.com/demo/repo/blob/main/');
    const data = created[0].data.datasets[0].data;
    expect(data[0].raw.path).toBe('src/main/java/Foo.java');
    expect(data[0].raw.url).toBe('https://github.com/demo/repo/blob/main/src/main/java/Foo.java');
    // The constructed repoUrl + path wins over a legacy embedded url
    expect(data[1].raw.url).toBe('https://github.com/demo/repo/blob/main/src/main/java/Both.java');
    // A bubble without a path keeps the payload's legacy url (still gated by
    // isHttpUrl in the click/hover handlers)
    expect(data[2].raw.url).toBe('https://legacy.example/Legacy.java');
    // A bubble with neither a path nor a legacy url stays non-clickable
    expect(data[3].raw.url).toBeNull();
    delete window.Chart;
  });

  it('encodes each path segment while preserving the / separators', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [{ x: 1, y: 1, r: 24, label: 'C#Foo.java', path: 'src/main/java/C#Foo.java? v=1.java' }]
    }, 'https://github.com/demo/repo/blob/main/');
    // File-name characters such as # and ? stay part of the path instead of
    // becoming URL fragment or query delimiters
    expect(created[0].data.datasets[0].data[0].raw.url)
      .toBe('https://github.com/demo/repo/blob/main/src/main/java/C%23Foo.java%3F%20v%3D1.java');
    delete window.Chart;
  });

  it('inserts the separator when the repository url lacks a trailing slash', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [{ x: 1, y: 1, r: 24, label: 'Foo.java', path: 'src/Foo.java' }]
    }, 'https://github.com/demo/repo');
    expect(created[0].data.datasets[0].data[0].raw.url)
      .toBe('https://github.com/demo/repo/src/Foo.java');
    delete window.Chart;
  });

  it('opens the clicked bubble source url in a new tab', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    const originalOpen = window.open;
    const opens = [];
    window.open = (...args) => { opens.push(args); };
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [{ x: 1, y: 1, r: 24, label: 'Foo.java', path: 'src/main/java/Foo.java' }]
    }, 'https://example.com/');
    created[0].options.onClick(new window.MouseEvent('click'), [{ datasetIndex: 0, index: 0 }], created[0]);
    expect(opens).toEqual([['https://example.com/src/main/java/Foo.java', '_blank', 'noopener']]);
    window.open = originalOpen;
  });

  it('ignores bubble clicks away from every bubble and on bubbles without a url', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    const originalOpen = window.open;
    const opens = [];
    window.open = (...args) => { opens.push(args); };
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [{ x: 1, y: 1, r: 24, label: 'Foo.java', path: 'src/main/java/Foo.java' }]
    }, 'https://example.com/');
    created[0].options.onClick(new window.MouseEvent('click'), [], created[0]);
    created[0].options.onClick(
      new window.MouseEvent('click'),
      [{ datasetIndex: 0, index: 0 }],
      { data: { datasets: [{ data: [{ x: 1, y: 1, r: 24, raw: {} }] }] } }
    );
    expect(opens).toEqual([]);
    window.open = originalOpen;
  });

  it('never calls window.open for javascript: or other non-http(s) urls', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    const originalOpen = window.open;
    const opens = [];
    window.open = (...args) => { opens.push(args); };
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [{ x: 1, y: 1, r: 24, label: 'Foo.java', path: 'src/main/java/Foo.java' }]
    }, 'https://example.com/');
    const onClick = created[0].options.onClick;
    const clickEvent = new window.MouseEvent('click');
    for (const url of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'ftp://example.com/Foo.java',
      '/relative/path',
      'not a url',
      { toString: () => 'javascript:alert(1)' }
    ]) {
      onClick(clickEvent, [{ datasetIndex: 0, index: 0 }], {
        data: { datasets: [{ data: [{ x: 1, y: 1, r: 24, raw: { url } }] }] }
      });
    }
    expect(opens).toEqual([]);
    window.open = originalOpen;
  });

  it('shows the click-to-open tooltip prompt only for openable http(s) urls', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', { bubbles: [] });
    const label = created[0].options.plugins.tooltip.callbacks.label;
    const promptFor = url => label({
      raw: { raw: { label: 'Foo.java', priority: 1, x: 1, y: 2, url } }
    }).filter(line => line === 'Click to open source file');
    expect(promptFor('https://example.com/Foo.java')).toEqual(['Click to open source file']);
    expect(promptFor('http://example.com/Foo.java')).toEqual(['Click to open source file']);
    expect(promptFor('javascript:alert(1)')).toEqual([]);
    expect(promptFor('/relative/path')).toEqual([]);
    expect(promptFor('')).toEqual([]);
    expect(promptFor(undefined)).toEqual([]);
  });

  it('labels C# class-name bubbles as Class and other bubbles as File', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [
        { x: 1, y: 1, r: 24, label: 'Shop.Order', path: 'src/Order.cs' },
        { x: 2, y: 2, r: 24, label: 'Order.java', path: 'src/Order.java' },
        { x: 3, y: 3, r: 24, label: 'Order.cs', path: 'src/Order.cs' }
      ]
    });
    const tooltip = created[0].options.plugins.tooltip.callbacks.label;
    const bubbles = created[0].data.datasets[0].data;

    expect(tooltip({ raw: bubbles[0] })[0]).toBe('Class: Shop.Order');
    expect(tooltip({ raw: bubbles[1] })[0]).toBe('File: Order.java');
    expect(tooltip({ raw: bubbles[2] })[0]).toBe('File: Order.cs');
  });

  it('shows a pointer cursor only while hovering a bubble with an openable http(s) url', () => {
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', {
      bubbles: [
        { x: 1, y: 1, r: 24, label: 'Foo.java', path: 'src/main/java/Foo.java' },
        { x: 2, y: 2, r: 24, label: 'Bar.java' },
        { x: 3, y: 3, r: 24, label: 'Baz.java' }
      ]
    }, 'https://example.com/');
    const onHover = created[0].options.onHover;
    const hoverEvent = { native: { target: canvas } };
    onHover(hoverEvent, [{ datasetIndex: 0, index: 0 }], created[0]);
    expect(canvas.style.cursor).toBe('pointer');
    onHover(hoverEvent, [{ datasetIndex: 0, index: 1 }], created[0]);
    expect(canvas.style.cursor).toBe('default');
    onHover(hoverEvent, [{ datasetIndex: 0, index: 2 }], created[0]);
    expect(canvas.style.cursor).toBe('default');
    onHover(hoverEvent, [], created[0]);
    expect(canvas.style.cursor).toBe('default');
    // event-target guard preserved: missing native target neither throws
    // nor touches the cursor.
    expect(() => onHover({ native: {} }, [{ datasetIndex: 0, index: 0 }], created[0])).not.toThrow();
    expect(canvas.style.cursor).toBe('default');
  });

  it('renders legend labels in a theme-resolved color with >= 4.5:1 contrast', () => {
    for (const [mode, background] of [['light', LIGHT_BG], ['dark', DARK_BG]]) {
      installThemeRadios(mode);
      const created = [];
      window.Chart = function (ctx, config) { created.push(config); };
      const canvas = document.getElementById('chart_GOD');
      initBubbleChart(canvas, 'God Classes', { bubbles: [] });
      const items = created[0].options.plugins.legend.labels.generateLabels();
      expect(items.length).toBeGreaterThan(0);

      // Chart.js draws each legend item's text from item.fontColor — with a
      // custom generateLabels, options.plugins.legend.labels.color is ignored.
      const legendColor = items[0].fontColor;
      items.forEach(item => expect(item.fontColor).toBe(legendColor));
      expect(legendColor).toBe(resolveLegendTextColor());
      expect(contrastAgainst(legendColor, background)).toBeGreaterThanOrEqual(4.5);
    }
    delete window.Chart;
  });
});

describe('resolveLegendTextColor', () => {
  afterEach(() => { delete window.matchMedia; });

  it('resolves a color that passes 4.5:1 on the light background', () => {
    installThemeRadios('light');
    expect(contrastAgainst(resolveLegendTextColor(), LIGHT_BG)).toBeGreaterThanOrEqual(4.5);
  });

  it('resolves a color that passes 4.5:1 on the dark background', () => {
    installThemeRadios('dark');
    expect(contrastAgainst(resolveLegendTextColor(), DARK_BG)).toBeGreaterThanOrEqual(4.5);
  });

  it('switches color per theme instead of one compromise gray', () => {
    installThemeRadios('light');
    const light = resolveLegendTextColor();
    installThemeRadios('dark');
    const dark = resolveLegendTextColor();
    expect(light).not.toBe(dark);
  });

  it('follows prefers-color-scheme while the system radio is checked', () => {
    installThemeRadios('system', true);
    const osDark = resolveLegendTextColor();
    installThemeRadios('dark');
    expect(resolveLegendTextColor()).toBe(osDark);

    installThemeRadios('system', false);
    const osLight = resolveLegendTextColor();
    installThemeRadios('light');
    expect(resolveLegendTextColor()).toBe(osLight);
  });

  it('falls back to the light color when media queries are unavailable', () => {
    installThemeRadios('system'); // no window.matchMedia (jsdom default)
    const color = resolveLegendTextColor();
    installThemeRadios('light');
    expect(resolveLegendTextColor()).toBe(color);
  });
});

describe('theme-change chart redraw', () => {
  afterEach(() => {
    delete window.Chart;
    delete window.matchMedia;
  });

  // The document (and thus the idempotent binding guard) is shared across
  // test files in a full run, so earlier files may already have bound the
  // radio listener. Reset the guard to force a fresh binding here — that
  // attaches the prefers-color-scheme listener this test captures. Later
  // tests use relative counts so extra stacked listeners stay harmless.
  it('redraws charts when the OS preference flips while system is checked', () => {
    installThemeRadios('system', false);
    let mediaListener = null;
    window.matchMedia = () => ({
      matches: false,
      addEventListener(type, listener) { mediaListener = listener; }
    });
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    expect(mediaListener).not.toBeNull();

    const updates = [];
    window.Chart = function () { return { update: () => updates.push('redraw') }; };
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    expect(updates.length).toBe(0);
    mediaListener();
    expect(updates.length).toBeGreaterThan(0);
  });

  it('prefers addEventListener when the MediaQueryList supports both listener APIs', () => {
    installThemeRadios('system');
    const bound = [];
    window.matchMedia = () => ({
      matches: false,
      addEventListener(type, listener) { bound.push(['modern', type, listener]); },
      addListener(listener) { bound.push(['legacy', listener]); }
    });
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();

    expect(bound).toHaveLength(1);
    expect(bound[0][0]).toBe('modern');
    expect(bound[0][1]).toBe('change');
    expect(bound[0][2]).toBeTypeOf('function');
  });

  it('falls back to addListener when the MediaQueryList lacks addEventListener', () => {
    installThemeRadios('system');
    let legacyListener = null;
    window.matchMedia = () => ({
      matches: false,
      addListener(listener) { legacyListener = listener; }
    });
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    expect(legacyListener).not.toBeNull();

    // The legacy subscription must drive the same redraw callback.
    const updates = [];
    window.Chart = function () { return { update: () => updates.push('redraw') }; };
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    expect(updates.length).toBe(0);
    legacyListener();
    expect(updates.length).toBeGreaterThan(0);
  });

  it('keeps working when the MediaQueryList exposes neither listener API', () => {
    installThemeRadios('system');
    window.matchMedia = () => ({ matches: false });
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    expect(() => bindThemeChartRedraw()).not.toThrow();
  });

  it('redraws live charts when a theme radio changes', () => {
    installThemeRadios('system');
    bindThemeChartRedraw(); // no-op: already bound above (and possibly earlier files)
    const updates = [];
    window.Chart = function () { return { update: () => updates.push('redraw') }; };
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    expect(updates.length).toBe(0);

    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(updates.length).toBeGreaterThan(0);
  });

  it('replaces the previous chart when the same canvas is re-initialized', () => {
    installThemeRadios('light');
    const instances = [];
    window.Chart = function () {
      const chart = { destroyed: false, update() {} };
      chart.destroy = () => { chart.destroyed = true; };
      instances.push(chart);
      return chart;
    };
    const canvas = document.getElementById('chart_GOD');
    initBubbleChart(canvas, 'God Classes', { bubbles: [] });
    initBubbleChart(canvas, 'God Classes', { bubbles: [] });
    expect(instances.length).toBe(2);
    expect(instances[0].destroyed).toBe(true);
    expect(instances[1].destroyed).toBe(false);
  });

  it('prunes charts whose canvas left the DOM and skips them on redraw', () => {
    installThemeRadios('system');
    bindThemeChartRedraw();
    document.body.innerHTML = `
      <input type="radio" name="rf-theme" id="rf-theme-light">
      <input type="radio" name="rf-theme" id="rf-theme-dark" checked>
      <input type="radio" name="rf-theme" id="rf-theme-system">
      <canvas id="chart_GOD"></canvas>
      <canvas id="chart_BRAIN"></canvas>`;
    let lastChart = null;
    window.Chart = function () {
      const updates = [];
      lastChart = { updates, update: () => updates.push('redraw') };
      return lastChart;
    };
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    const god = lastChart;
    initBubbleChart(document.getElementById('chart_BRAIN'), 'Brain Methods', { bubbles: [] });
    const brain = lastChart;

    const trigger = () => {
      const radio = document.getElementById('rf-theme-light');
      radio.checked = true;
      radio.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    trigger();
    const godRedraws = god.updates.length;
    const brainRedraws = brain.updates.length;
    expect(godRedraws).toBeGreaterThan(0);
    expect(brainRedraws).toBe(godRedraws); // both live: redrawn together

    document.getElementById('chart_BRAIN').remove();
    trigger();
    expect(god.updates.length).toBeGreaterThan(godRedraws); // still live
    expect(brain.updates.length).toBe(brainRedraws); // stale entry pruned, not redrawn
  });

  it('destroys the chart of a canvas that left the DOM before pruning it', () => {
    installThemeRadios('system');
    bindThemeChartRedraw();
    document.body.innerHTML = `
      <input type="radio" name="rf-theme" id="rf-theme-light">
      <input type="radio" name="rf-theme" id="rf-theme-dark" checked>
      <input type="radio" name="rf-theme" id="rf-theme-system">
      <canvas id="chart_GOD"></canvas>`;
    const chart = {
      destroyed: false,
      update() {},
      destroy() { chart.destroyed = true; }
    };
    window.Chart = function () { return chart; };
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    expect(chart.destroyed).toBe(false);

    // The re-render threw the canvas away: the next theme change must
    // release the Chart.js instance, not merely drop the registry entry.
    document.getElementById('chart_GOD').remove();
    const radio = document.getElementById('rf-theme-light');
    radio.checked = true;
    radio.dispatchEvent(new window.Event('change', { bubbles: true }));

    expect(chart.destroyed).toBe(true);
  });
});

describe('destroyBubbleCharts', () => {
  afterEach(() => { delete window.Chart; });

  it('destroys every live chart and clears the registry', () => {
    installThemeRadios('light');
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
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    const second = document.createElement('canvas');
    second.id = 'chart_BRAIN';
    document.body.appendChild(second);
    initBubbleChart(second, 'Brain Methods', { bubbles: [] });
    expect(instances.length).toBe(2);

    destroyBubbleCharts();
    expect(instances.map(c => c.destroyed)).toEqual([true, true]);

    // Registry cleared: a theme change must not touch the destroyed charts.
    const updates = [];
    instances.forEach(c => (c.update = () => updates.push('redraw')));
    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(updates.length).toBe(0);
  });

  it('tolerates chart stubs without a destroy method', () => {
    installThemeRadios('light');
    window.Chart = function () {
      return { update() {} }; // no destroy: must not throw
    };
    initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
    expect(() => destroyBubbleCharts()).not.toThrow();
  });
});

describe('destroyPopupGraphState', () => {
  let previousWindow;
  let previousDocument;
  let dom;
  let media;
  let mediaListener;
  let parsed;
  let zoomed;
  let destroyedPanZoom;
  let rejectDot;
  const data = {
    classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false },
    packageMap: { hierarchy: packageHierarchy, hasEdges: true },
    classCycles: { largestCycle: { cycleIdentifier: 'cycle_0', hierarchy: cycleHierarchy } }
  };

  beforeEach(() => {
    previousWindow = globalThis.window;
    previousDocument = globalThis.document;
    dom = new JSDOM('<!doctype html><html><body></body></html>');
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    installThemeRadios('system');
    mediaListener = null;
    media = {
      matches: false,
      addEventListener(type, listener) {
        expect(type).toBe('change');
        mediaListener = listener;
      }
    };
    window.matchMedia = () => media;
    parsed = [];
    zoomed = [];
    destroyedPanZoom = [];
    rejectDot = () => false;
    window.Vizdom = {
      DotParser: class {
        parse(dot) {
          parsed.push(dot);
          if (rejectDot(dot)) throw new Error('invalid graph');
          return {
            to_directed() { return this; },
            layout() { return this; },
            to_svg() { return { to_string: () => '<svg xmlns="http://www.w3.org/2000/svg" width="1"></svg>' }; }
          };
        }
      }
    };
    window.svgPanZoom = (selector, options) => {
      zoomed.push({ svg: document.querySelector(selector), options });
      return { destroy: () => destroyedPanZoom.push(selector) };
    };
    bindThemeChartRedraw();
    mediaListener(); // Prune entries from earlier tests before reusing graph IDs.
    document.body.insertAdjacentHTML('beforeend',
      '<div id="classGraph"></div><div id="packageGraph"></div><div id="cycle_0"></div>');
  });

  afterEach(() => {
    // Prune this case's graph entries before restoring the shared document.
    document.body.innerHTML = '';
    rejectDot = () => false;
    mediaListener();
    destroyPopupGraphState();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
  });

  it('disposes every retained popup renderer and clears the registry', () => {
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    window.graphology = { Graph: class { nodes() { return []; } forEachNeighbor() {} setNodeAttribute() {} } };
    const killed = [];
    window.Sigma = function () {
      return { on() {}, setSetting() {}, scheduleRefresh() {}, getSetting: () => undefined, kill: () => killed.push(true) };
    };
    document.body.innerHTML = `
      <div class="overlay" id="overlay" style="display:none"></div>
      <div class="popup" id="popup-classGraph" style="display:none">
        <div id="graph-container-classGraph"></div>
      </div>`;
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    expect(killed).toHaveLength(0);

    destroyPopupGraphState();
    expect(killed).toHaveLength(1);
    destroyPopupGraphState();
    expect(killed).toHaveLength(1); // cleared: a second teardown must not dispose twice
  });

  it('destroys retained pan/zoom instances and clears retained graph entries', async () => {
    await initWasmGraphs(data);
    expect(zoomed).toHaveLength(3);
    expect(destroyedPanZoom).toHaveLength(0);

    destroyPopupGraphState();

    expect(destroyedPanZoom).toHaveLength(3);
    // Retained entries were cleared, so a theme change must not re-render.
    parsed.length = 0;
    mediaListener();
    expect(parsed).toHaveLength(0);
  });
});

describe('initDisharmonyCharts', () => {
  it('initializes one chart per disharmony with an existing canvas', () => {
    document.body.innerHTML = '<canvas id="chart_GOD"></canvas>';
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    initDisharmonyCharts([
      { anchorId: 'GOD', title: 'God Classes', chart: { bubbles: [{ x: 1, y: 1, r: 5, path: 'src/Foo.java' }] } },
      { anchorId: 'BRAIN', title: 'Brain Methods', chart: { bubbles: [{ x: 2, y: 3, r: 2, path: 'src/Bar.java' }] } }
    ], 'https://example.com/');
    expect(created.length).toBe(1); // no canvas for BRAIN
    // The report repoUrl is combined with each bubble's path
    expect(created[0].data.datasets[0].data[0].raw.url).toBe('https://example.com/src/Foo.java');
    delete window.Chart;
  });

  it('leaves bubble urls unset when no repoUrl is available', () => {
    document.body.innerHTML = '<canvas id="chart_GOD"></canvas>';
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    initDisharmonyCharts([
      { anchorId: 'GOD', title: 'God Classes', chart: { bubbles: [{ x: 1, y: 1, r: 5, path: 'src/Foo.java' }] } }
    ]);
    expect(created.length).toBe(1);
    expect(created[0].data.datasets[0].data[0].raw.url).toBeNull();
    delete window.Chart;
  });

  it('skips disharmonies without chart data', () => {
    document.body.innerHTML = '<canvas id="chart_GOD"></canvas>';
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    initDisharmonyCharts([{ anchorId: 'GOD', title: 'God Classes' }], 'https://example.com/');
    expect(created.length).toBe(0);
    delete window.Chart;
  });
});

// Each case owns its document so event subscriptions do not accumulate and
// exact redraw counts can catch accidental duplicate binding.
describe('theme redraw regressions', () => {
  let previousWindow;
  let previousDocument;
  let dom;
  let media;
  let mediaListener;
  let parsed;
  let zoomed;
  let destroyedPanZoom;
  let rejectDot;
  const data = {
    classMap: { hierarchy: classHierarchy },
    packageMap: { hierarchy: packageHierarchy, hasEdges: true },
    classCycles: { largestCycle: { cycleIdentifier: 'cycle_0', hierarchy: cycleHierarchy } }
  };

  beforeEach(() => {
    previousWindow = globalThis.window;
    previousDocument = globalThis.document;
    dom = new JSDOM('<!doctype html><html><body></body></html>');
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    installThemeRadios('system');
    mediaListener = null;
    media = {
      matches: false,
      addEventListener(type, listener) {
        expect(type).toBe('change');
        mediaListener = listener;
      }
    };
    window.matchMedia = () => media;
    parsed = [];
    zoomed = [];
    destroyedPanZoom = [];
    rejectDot = () => false;
    window.Vizdom = {
      DotParser: class {
        parse(dot) {
          parsed.push(dot);
          if (rejectDot(dot)) throw new Error('invalid graph');
          return {
            to_directed() { return this; },
            layout() { return this; },
            to_svg() { return { to_string: () => '<svg xmlns="http://www.w3.org/2000/svg" width="1"></svg>' }; }
          };
        }
      }
    };
    window.svgPanZoom = (selector, options) => {
      zoomed.push({ svg: document.querySelector(selector), options });
      return { destroy: () => destroyedPanZoom.push(selector) };
    };
    bindThemeChartRedraw();
    mediaListener(); // Prune entries from earlier tests before reusing graph IDs.
    document.body.insertAdjacentHTML('beforeend',
      '<div id="classGraph"></div><div id="packageGraph"></div><div id="cycle_0"></div>');
  });

  afterEach(() => {
    // Prune this case's graph entries before restoring the shared document.
    document.body.innerHTML = '';
    rejectDot = () => false;
    mediaListener();
    destroyBubbleCharts();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
  });

  function selectTheme(mode) {
    const radio = document.getElementById(`rf-theme-${mode}`);
    radio.checked = true;
    radio.dispatchEvent(new window.Event('change', { bubbles: true }));
  }

  it('recolors every graph on OS changes and reattaches pan/zoom to fresh SVGs', async () => {
    await initWasmGraphs(data);
    expect(parsed).toEqual([lightDot(classHierarchy), lightPackageDot(packageHierarchy), lightDot(cycleHierarchy)]);
    const originalSvgs = zoomed.map(entry => entry.svg);
    parsed.length = 0;
    zoomed.length = 0;
    media.matches = true;
    mediaListener();
    expect(parsed).toEqual([darkDot(classHierarchy), darkPackageDot(packageHierarchy), darkDot(cycleHierarchy)]);
    expect(parsed[1]).toContain('fontcolor = "#9fb0c0"');
    expect(zoomed).toHaveLength(3);
    expect(destroyedPanZoom).toHaveLength(3);
    zoomed.forEach(({ svg, options }, i) => {
      expect(svg).not.toBeNull();
      expect(svg).not.toBe(originalSvgs[i]);
      expect(svg.classList.contains('fullscreen-svg')).toBe(true);
      expect(options).toEqual({ zoomEnabled: true, controlIconsEnabled: true });
    });
    parsed.length = 0;
    media.matches = false;
    mediaListener();
    expect(parsed).toEqual([lightDot(classHierarchy), lightPackageDot(packageHierarchy), lightDot(cycleHierarchy)]);
    expect(destroyedPanZoom).toHaveLength(6);
  });

  it('removes unsafe SVG markup and attributes before injecting vizdom output', async () => {
    window.Vizdom = {
      DotParser: class {
        parse() {
          return {
            to_directed() { return this; },
            layout() { return this; },
            to_svg() {
              return {
                to_string: () => '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><g onclick="alert(1)"><a href="javascript:alert(1)"><text>x</text></a></g></svg>'
              };
            }
          };
        }
      }
    };

    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });

    const svg = document.querySelector('#classGraph svg');
    expect(svg.querySelector('script')).toBeNull();
    expect(svg.querySelector('[onclick]')).toBeNull();
    expect(svg.querySelector('a').hasAttribute('href')).toBe(false);
  });

  it('removes SMIL animation elements that could mutate sanitized SVG attributes', async () => {
    window.Vizdom = {
      DotParser: class {
        parse() {
          return {
            to_directed() { return this; },
            layout() { return this; },
            to_svg() {
              return {
                to_string: () => '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="onbegin" to="alert(1)"/><g><a href="https://example.com/"><text>x</text></a></g></svg>'
              };
            }
          };
        }
      }
    };

    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });

    const svg = document.querySelector('#classGraph svg');
    expect(svg.querySelector('set')).toBeNull();
    expect(svg.querySelector('animate')).toBeNull();
    expect(svg.querySelector('a').getAttribute('href')).toBe('https://example.com/');
  });

  it.each(['light', 'dark'])('honors explicit %s mode when the OS preference changes', async mode => {
    selectTheme(mode);
    await initWasmGraphs({ classMap: data.classMap });
    const expected = mode === 'light' ? lightDot(classHierarchy) : darkDot(classHierarchy);
    expect(parsed).toEqual([expected]);
    parsed.length = 0;
    media.matches = true;
    mediaListener();
    media.matches = false;
    mediaListener();
    expect(parsed).toEqual([expected, expected]);
  });

  it('binds graph redraw only once and ignores unrelated form changes', async () => {
    await initWasmGraphs({ classMap: data.classMap });
    bindThemeChartRedraw();
    parsed.length = 0;
    const unrelated = document.createElement('input');
    unrelated.name = 'table-filter';
    document.body.appendChild(unrelated);
    unrelated.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(parsed).toEqual([]);
    selectTheme('dark');
    expect(parsed).toEqual([darkDot(classHierarchy)]);
  });

  it('uses the latest report hierarchy when a container is reused', async () => {
    await initWasmGraphs({ classMap: data.classMap });
    await initWasmGraphs({ classMap: { hierarchy: replacementHierarchy } });
    parsed.length = 0;
    selectTheme('dark');
    selectTheme('light');
    expect(parsed).toEqual([darkDot(replacementHierarchy), lightDot(replacementHierarchy)]);
  });

  it('continues redrawing healthy graphs when another graph cannot be parsed', async () => {
    await initWasmGraphs(data);
    const previousClassSvg = document.querySelector('#classGraph svg');
    const previousPackageSvg = document.querySelector('#packageGraph svg');
    parsed.length = 0;
    // All synthesized DOT shares the `strict digraph G` header, so reject on
    // the class graph's own cluster label instead.
    rejectDot = dot => dot.includes('label="c"');
    const warning = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      selectTheme('dark');
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls[0][0]).toBe('WASM graph re-render failed:');
      expect(parsed).toHaveLength(3);
      expect(document.querySelector('#classGraph svg')).toBe(previousClassSvg);
      expect(document.querySelector('#packageGraph svg')).not.toBe(previousPackageSvg);
    } finally {
      warning.mockRestore();
    }
  });

  it('keeps the current SVG and zoom controls if the redraw SVG is invalid', async () => {
    await initWasmGraphs(data);
    const original = document.querySelector('#classGraph svg');
    const invalid = spyOn(window.XMLSerializer.prototype, 'serializeToString')
      .mockImplementationOnce(() => { throw new Error('cannot serialize SVG'); });
    const warning = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      selectTheme('dark');
      expect(warning).toHaveBeenCalledTimes(1);
      expect(document.querySelector('#classGraph svg')).toBe(original);
      expect(destroyedPanZoom).not.toContain('#classGraph svg');
    } finally {
      invalid.mockRestore();
      warning.mockRestore();
    }
  });

  it('renders tick labels in a theme-resolved color', () => {
    for (const mode of ['light', 'dark']) {
      installThemeRadios(mode);
      const created = [];
      window.Chart = function (ctx, config) { created.push(config); };
      initBubbleChart(document.getElementById('chart_GOD'), 'God Classes', { bubbles: [] });
      for (const axisName of ['x', 'y']) {
        expect(created[0].options.scales[axisName].ticks.color).toBeTypeOf('function');
        expect(created[0].options.scales[axisName].ticks.color()).toBe(resolveLegendTextColor());
      }
    }
  });

  it('permanently prunes removed graphs until they are initialized again', async () => {
    await initWasmGraphs(data);
    document.getElementById('classGraph').remove();
    mediaListener();
    document.body.insertAdjacentHTML('beforeend', '<div id="classGraph"></div>');
    parsed.length = 0;
    mediaListener();
    expect(parsed).toEqual([lightPackageDot(packageHierarchy), lightDot(cycleHierarchy)]);
    expect(document.getElementById('classGraph').innerHTML).toBe('');
  });

  it('updates both axis colors on the existing chart without changing custom titles', () => {
    let config;
    const colors = [];
    window.Chart = function (_canvas, options) {
      config = options;
      return { update() {
        colors.push(['x', 'y'].map(axis => config.options.scales[axis].title.color()));
      } };
    };
    initBubbleChart(document.getElementById('chart_GOD'), 'Custom report', {
      xaxisLabel: 'Complexity (Δ)', yaxisLabel: 'Churn (%)', bubbles: []
    });
    selectTheme('dark');
    selectTheme('light');
    expect(colors).toHaveLength(2);
    for (const color of colors[0]) {
      expect(contrastAgainst(color, DARK_BG)).toBeGreaterThanOrEqual(4.5);
    }
    for (const color of colors[1]) {
      expect(contrastAgainst(color, LIGHT_BG)).toBeGreaterThanOrEqual(4.5);
    }
    expect(colors[0][0]).not.toBe(colors[1][0]);
    expect(config.options.scales.x.title.text).toBe(`Complexity (Δ) ${LONG_ARROW}`);
    expect(config.options.scales.y.title.text).toBe(`Churn (%) ${LONG_ARROW}`);
    expect(config.options.scales.x.title.display).toBe(true);
    expect(config.options.scales.y.title.display).toBe(true);
  });

  it('uses default titles for empty and null axis labels', () => {
    let config;
    window.Chart = function (_canvas, options) { config = options; };
    initBubbleChart(document.getElementById('chart_GOD'), 'Empty labels', {
      xaxisLabel: '', yaxisLabel: null, bubbles: []
    });
    expect(config.options.scales.x.title.text).toBe(`Effort to refactor ${LONG_ARROW}`);
    expect(config.options.scales.y.title.text).toBe(`Relative churn (impact) ${LONG_ARROW}`);
  });
});

describe('initWasmGraphs', () => {
  // Minimal DotParser stub: records the parsed dot and yields a fixed SVG.
  function stubVizdom() {
    const captured = [];
    window.Vizdom = {
      DotParser: class {
        parse(dot) {
          captured.push(dot);
          return {
            to_directed() { return this; },
            layout() { return this; },
            to_svg() {
              return {
                // mirrors real vizdom: every hyperlinked node wraps in
                // <a href=...> without a target — graphs carry several
                to_string: () =>
                  '<svg xmlns="http://www.w3.org/2000/svg" width="1"><a href="https://github.com/x/y/blob/main/src/A.java"><ellipse/></a>' +
                  '<a href="https://github.com/x/y/blob/main/src/B.java"><ellipse/></a></svg>'
              };
            }
          };
        }
      }
    };
    return captured;
  }

  afterEach(() => { delete window.Vizdom; delete window.matchMedia; });

  it('resolves gracefully when the WASM loader is unavailable', async () => {
    document.body.innerHTML = '<div id="classGraph"></div>';
    // No network/WASM in tests: must resolve, not reject
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
  });

  it('renders the package graph through vizdom with its flat ellipse DOT', async () => {
    installThemeRadios('light', false);
    const graph = document.createElement('div');
    graph.id = 'packageGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    await initWasmGraphs({ packageMap: { hierarchy: packageHierarchy, dotThresholdExceeded: false, hasEdges: true } });
    expect(captured).toEqual([lightPackageDot(packageHierarchy)]);
    expect(captured[0]).toContain('shape=ellipse');
    expect(document.querySelector('#packageGraph svg').classList.contains('fullscreen-svg')).toBe(true);
  });

  it('hyperlinks rendered class and package nodes when the report carries a repository URL', async () => {
    installThemeRadios('light', false);
    const classGraph = document.createElement('div');
    classGraph.id = 'classGraph';
    const packageGraph = document.createElement('div');
    packageGraph.id = 'packageGraph';
    document.body.append(classGraph, packageGraph);
    const captured = stubVizdom();
    const withPaths = JSON.parse(JSON.stringify(classHierarchy));
    withPaths.packages[0].classes[0].path = 'src/main/java/c/A.java';
    const packageWithPaths = JSON.parse(JSON.stringify(packageHierarchy));
    packageWithPaths.packages[0].children[0].path = 'src/main/java/p/p1/';
    await initWasmGraphs({
      project: { repoUrl: 'https://github.com/x/y/blob/main/' },
      classMap: { hierarchy: withPaths, dotThresholdExceeded: false },
      packageMap: { hierarchy: packageWithPaths, dotThresholdExceeded: false, hasEdges: true }
    });
    const classDot = captured[0];
    expect(classDot).toContain(
      'A [ shape=ellipse URL="https://github.com/x/y/blob/main/src/main/java/c/A.java" target="_blank"]');
    const packageDot = captured[1];
    expect(packageDot).toContain(
      'package_p1 [label="p.p1" shape=ellipse URL="https://github.com/x/y/blob/main/src/main/java/p/p1/" target="_blank"]');
    // and the inline render restores the anchor target vizdom drops
    expect(classGraph.querySelector('a').getAttribute('target')).toBe('_blank');
  });

  it('renders the package graph with dark edge labels while the dark palette is active', async () => {
    installThemeRadios('dark', false);
    const graph = document.createElement('div');
    graph.id = 'packageGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    await initWasmGraphs({ packageMap: { hierarchy: packageHierarchy, dotThresholdExceeded: false, hasEdges: true } });
    expect(captured).toEqual([darkPackageDot(packageHierarchy)]);
    expect(captured[0]).toContain('fontcolor = "#9fb0c0"');
  });

  it('skips graphs whose dot threshold was exceeded', async () => {
    document.body.innerHTML = '<div id="classGraph"></div>';
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: true } });
    expect(document.getElementById('classGraph').innerHTML).toBe('');
  });

  it('synthesizes the hierarchy DOT while the light palette is active', async () => {
    installThemeRadios('light', false);
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    expect(captured).toEqual([lightDot(classHierarchy)]);
  });

  it('synthesizes edge fontcolor = #9fb0c0 while the dark palette is active', async () => {
    installThemeRadios('dark', false);
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    expect(captured).toEqual([darkDot(classHierarchy)]);
    expect(captured[0]).toContain('fontcolor = "#9fb0c0"');
    expect(graph.querySelector('a').getAttribute('target')).toBe('_blank');
    expect(graph.querySelector('svg').classList.contains('fullscreen-svg')).toBe(true);
  });

  it('re-synthesizes graphs with fresh label colors when a theme radio changes', async () => {
    installThemeRadios('light', false);
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    const lightParses = captured.length;
    expect(captured.every(d => !d.includes('fontcolor'))).toBe(true);

    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(captured.length).toBeGreaterThan(lightParses);
    expect(captured[captured.length - 1]).toContain('fontcolor = "#9fb0c0"');

    // Switching back re-renders the plain light-palette DOT again.
    const lightBack = document.getElementById('rf-theme-light');
    lightBack.checked = true;
    lightBack.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(captured[captured.length - 1]).toBe(lightDot(classHierarchy));
  });

  it('restores target="_blank" on every encoded anchor, including after a theme redraw', async () => {
    installThemeRadios('light', false);
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    stubVizdom();
    const withPaths = JSON.parse(JSON.stringify(classHierarchy));
    withPaths.packages[0].classes[0].path = 'src/main/java/c/A.java';
    withPaths.packages[0].classes[1].path = 'src/main/java/c/B.java';
    await initWasmGraphs({
      project: { repoUrl: 'https://github.com/x/y/blob/main/' },
      classMap: { hierarchy: withPaths, dotThresholdExceeded: false }
    });
    const assertAllAnchorsTargetBlank = () => {
      const anchors = graph.querySelectorAll('a');
      expect(anchors.length).toBe(2);
      for (const anchor of anchors) {
        expect(anchor.getAttribute('target')).toBe('_blank');
      }
    };
    // initial render: both encoded anchors get the target vizdom drops
    assertAllAnchorsTargetBlank();

    // theme redraw re-renders through the same path: both must keep it
    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assertAllAnchorsTargetBlank();
  });

  it('prunes graphs whose container left the DOM on theme change', async () => {
    installThemeRadios('light', false);
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    const initial = captured.length;

    // The re-render threw the graph container away: next theme change must
    // not re-parse this graph at all.
    graph.remove();
    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(captured.length).toBe(initial);
  });

  it('renders the legacy classMap.dot through vizdom when no hierarchy exists', async () => {
    installThemeRadios('light', false);
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    // Older RefactorFirst reports ship only the raw classMap.dot string with
    // no hierarchy to synthesize from: the inline graph renders it verbatim,
    // like the popup path does.
    const legacyDot = 'strict digraph legacy { A; B; A -> B [ label = "1" weight = "1" ]; }';
    await initWasmGraphs({ classMap: { dot: legacyDot, dotThresholdExceeded: false } });
    expect(captured).toEqual([legacyDot]);
    expect(graph.querySelector('svg').classList.contains('fullscreen-svg')).toBe(true);
  });

  it('retains the legacy dot so theme redraws re-render it verbatim', async () => {
    installThemeRadios('light', false);
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    const legacyDot = 'strict digraph legacy { A; B; A -> B [ label = "1" weight = "1" ]; }';
    await initWasmGraphs({ classMap: { dot: legacyDot, dotThresholdExceeded: false } });
    expect(captured).toEqual([legacyDot]);

    // The retained entry re-parses the raw DOT on every theme change: there
    // is no hierarchy to re-synthesize and no palette fontcolor to bake in,
    // so the legacy report renders consistently on both palettes.
    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(captured[captured.length - 1]).toBe(legacyDot);

    const lightBack = document.getElementById('rf-theme-light');
    lightBack.checked = true;
    lightBack.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(captured[captured.length - 1]).toBe(legacyDot);
    expect(captured.every(dot => dot === legacyDot)).toBe(true);
  });

  it('renders nothing when the classMap carries neither hierarchy nor dot', async () => {
    installThemeRadios('light', false);
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    await initWasmGraphs({ classMap: { dotThresholdExceeded: false } });
    expect(captured).toEqual([]);
    expect(graph.innerHTML).toBe('');
  });

  it('keeps synthesizing from the hierarchy when the report also ships a raw dot', async () => {
    installThemeRadios('light', false);
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    const captured = stubVizdom();
    // Modern reports may still carry the raw dot next to the hierarchy: the
    // synthesis wins, and the retained entry carries no dot to fall back to.
    await initWasmGraphs({
      classMap: { hierarchy: classHierarchy, dot: 'strict digraph legacy { L; }', dotThresholdExceeded: false }
    });
    expect(captured).toEqual([lightDot(classHierarchy)]);

    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(captured[captured.length - 1]).toBe(darkDot(classHierarchy));
  });
});


describe('popup helpers', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="open-popup">Open</button>
      <div class="overlay" id="overlay" style="display:none"></div>
      <div class="popup" id="popup-classGraph" style="display:none">
        <button type="button" class="close-btn">Close</button>
        <div id="graph-container-classGraph"></div>
        <button type="button" id="popup-last">Last</button>
      </div>`;
  });

  it('showPopup reveals the overlay and popup', () => {
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    expect(document.getElementById('overlay').style.display).toBe('block');
    expect(document.getElementById('popup-classGraph').style.display).toBe('block');
  });

  it('hidePopup hides overlay and popups and clears graph containers', () => {
    document.getElementById('graph-container-classGraph').innerHTML = '<svg></svg>';
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    hidePopup();
    expect(document.getElementById('overlay').style.display).toBe('none');
    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
    expect(document.getElementById('graph-container-classGraph').innerHTML).toBe('');
  });

  it('disposes the Sigma instance and returns focus to the popup trigger', () => {
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    window.graphology = {
      Graph: class {
        nodes() { return []; }
        forEachNeighbor() {}
        setNodeAttribute() {}
      }
    };
    let killed = 0;
    const instance = {
      on() {},
      setSetting() {},
      scheduleRefresh() {},
      getSetting() { return undefined; },
      kill() { killed++; }
    };
    window.Sigma = function () { return instance; };

    const trigger = document.getElementById('open-popup');
    trigger.focus();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}', trigger);
    hidePopup();

    expect(killed).toBe(1);
    expect(document.activeElement).toBe(trigger);
  });

  it('moves focus into the popup and traps Tab at both ends', () => {
    const trigger = document.getElementById('open-popup');
    const close = document.querySelector('.close-btn');
    const last = document.getElementById('popup-last');
    trigger.focus();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}', trigger);

    expect(document.activeElement).toBe(close);
    close.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(last);
    last.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(close);
  });

  it('ignores disabled and hidden controls when trapping Tab from outside the popup', () => {
    const popup = document.getElementById('popup-classGraph');
    const trigger = document.getElementById('open-popup');
    const close = document.querySelector('.close-btn');
    const disabledFirst = document.createElement('button');
    disabledFirst.type = 'button';
    disabledFirst.disabled = true;
    disabledFirst.textContent = 'Disabled';
    popup.insertBefore(disabledFirst, close);

    const hiddenFirst = document.createElement('button');
    hiddenFirst.type = 'button';
    hiddenFirst.hidden = true;
    hiddenFirst.textContent = 'Hidden';
    popup.insertBefore(hiddenFirst, close);

    trigger.focus();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}', trigger);
    expect(document.activeElement).toBe(close);

    const outside = document.createElement('button');
    outside.type = 'button';
    outside.textContent = 'Outside';
    document.body.appendChild(outside);
    outside.focus();

    expect(document.activeElement === close).toBe(true);
    const tab = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    outside.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);
    expect(popup.getAttribute('role')).toBe('dialog');
    expect(popup.getAttribute('aria-modal')).toBe('true');
  });

  it('does not open a stale 3D popup after it is closed while waiting for the widget', async () => {
    let resolveWidget;
    window.rfForceGraphReady = new Promise(resolve => { resolveWidget = resolve; });
    const request = createForceGraph('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');

    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
    hidePopup();
    resolveWidget(() => {});
    await request;
    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
  });

  it('does not open a 3D popup on a replacement container after its markup is replaced mid-wait', async () => {
    let resolveWidget;
    window.rfForceGraphReady = new Promise(resolve => { resolveWidget = resolve; });
    const built = [];
    const chain = {};
    for (const method of [
      'graphData', 'nodeLabel', 'width', 'height', 'nodeThreeObject', 'linkColor',
      'linkWidth', 'linkDirectionalParticles', 'linkDirectionalParticleWidth',
      'onNodeHover', 'onLinkHover'
    ]) {
      chain[method] = function () { return this; };
    }
    delete window.ForceGraph3D;
    const trackedConstructor = function () { built.push(true); return chain; };
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    window.SpriteText = function () { return {}; };
    const request = createForceGraph('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');

    // The initiating report's popup markup is swapped for a fresh same-named
    // container while the 3D widget promise is still pending: the open must
    // keep the initiating identity and must not resolve onto the replacement.
    const replacement = document.createElement('div');
    replacement.className = 'popup';
    replacement.id = 'popup-classGraph';
    replacement.style.display = 'none';
    const replacementContainer = document.createElement('div');
    replacementContainer.id = 'graph-container-classGraph';
    replacement.appendChild(replacementContainer);
    document.getElementById('popup-classGraph').replaceWith(replacement);

    resolveWidget(trackedConstructor);
    await request;

    expect(built).toHaveLength(0);
    expect(document.getElementById('overlay').style.display).toBe('none');
    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
    delete window.rfForceGraphReady;
    delete window.ForceGraph3D;
    delete window.SpriteText;
    delete window.graphlibDot;
  });

  it('bounds a pending bridge promise and allows retry after the bridge becomes ready', async () => {
    resetWidgetRegistry();
    const timer = spyOn(globalThis, 'setTimeout');
    const warning = spyOn(console, 'warn').mockImplementation(() => {});
    let deadline;
    timer.mockImplementation((callback, delay) => {
      expect(delay).toBe(30000);
      deadline = callback;
      return 0;
    });
    let resolveWidget;
    window.rfForceGraphReady = new Promise(resolve => { resolveWidget = resolve; });
    const constructor = function () {
      return new Proxy({}, { get: () => function () { return this; } });
    };
    window.SpriteText = function () {};
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    const open = () => createForceGraph('popup-classGraph', 'graph-container-classGraph', 'empty');
    const popup = document.getElementById('popup-classGraph');
    try {
      const pending = open();
      expect(deadline).toBeTypeOf('function');
      deadline();
      await pending;
      expect(popup.style.display).toBe('none');
      expect(warning).toHaveBeenCalledWith('3D force graph widget is not available');

      window.ForceGraph3D = constructor;
      window.__rfMarkWidgetReady('3d-force-graph');
      resolveWidget(constructor);
      await open();
      expect(popup.style.display).toBe('block');
    } finally {
      hidePopup();
      timer.mockRestore();
      warning.mockRestore();
      delete window.rfForceGraphReady;
      delete window.ForceGraph3D;
      delete window.SpriteText;
      delete window.graphlibDot;
      resetWidgetRegistry();
    }
  });

  it('leaves the 3D popup closed while graphlib-dot is pending and reports its failure', async () => {
    resetWidgetRegistry();
    window.ForceGraph3D = () => {};
    delete window.graphlibDot;
    const failure = spyOn(window, '__rfAnnounceWidgetFailure');
    const warning = spyOn(console, 'warn').mockImplementation(() => {});
    const popup = document.getElementById('popup-classGraph');
    try {
      const pending = createForceGraph('popup-classGraph', 'graph-container-classGraph', 'empty');
      await Promise.resolve();
      expect(popup.style.display).toBe('none');
      window.__rfAnnounceWidgetFailure('graphlib-dot');
      failure.mockClear();
      await pending;
      expect(popup.style.display).toBe('none');
      expect(failure).toHaveBeenCalledWith('graphlib-dot');
    } finally {
      hidePopup();
      failure.mockRestore();
      warning.mockRestore();
      delete window.ForceGraph3D;
      resetWidgetRegistry();
    }
  });

  it('waits for late bridge readiness when its promise is not installed yet', async () => {
    resetWidgetRegistry();
    delete window.ForceGraph3D;
    delete window.rfForceGraphReady;
    window.SpriteText = function () { return {}; };
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    const chain = {};
    for (const method of [
      'graphData', 'nodeLabel', 'width', 'height', 'nodeThreeObject', 'linkColor',
      'linkWidth', 'linkDirectionalParticles', 'linkDirectionalParticleWidth',
      'onNodeHover', 'onLinkHover'
    ]) {
      chain[method] = function () { return this; };
    }

    const request = createForceGraph('popup-classGraph', 'graph-container-classGraph', 'empty');
    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
    window.ForceGraph3D = function () { return chain; };
    window.__rfMarkWidgetReady('3d-force-graph');
    await request;

    expect(document.getElementById('popup-classGraph').style.display).toBe('block');
    hidePopup();
    resetWidgetRegistry();
  });
});

// DOT-graph hover highlights (vizdom SVGs): mousing over an edge emphasizes
// the edge and both endpoint nodes; mousing over a node colors the incoming
// edges + source nodes and the outgoing edges + sink nodes differently. The
// neighbor model derives from the vizdom <title> texts (node ids and
// "Source -> Target" edge titles); lib/report-view.js toggles rf-hover-*
// state classes, and the palette rules in globals.css do the restyling.
describe('graph hover highlights', () => {
  // Mirrors the vizdom 0.1.19 SVG structure: g.edge/g.node groups carrying
  // <title> with the DOT node ids, curves as stroke paths, arrowheads as
  // polygons, node shapes as ellipses inside <a> wrappers.
  const HOVER_SVG = ''
    + '<svg xmlns="http://www.w3.org/2000/svg" width="1">'
    + '<g class="graph" id="graph-0"><title>G</title><g id="a-graph-0">'
    + '<a title="G"><rect id="graph-bg" fill="transparent" stroke="transparent"/></a></g></g>'
    + '<g class="cluster" id="cluster-0"><title>c</title><g id="a-cluster-0">'
    + '<a title="c"><rect fill="white" stroke="black"/></a></g></g>'
    + '<g class="edge" id="edge-0"><title>A -> B</title><g id="a-edge-0">'
    + '<a title="A -> B"><path id="curve-0" d="M0 0" fill="none" stroke="black"/>'
    + '<polygon id="arrow-0" fill="black"/></a></g></g>'
    + '<g class="edge" id="edge-1"><title>C -> A</title><g id="a-edge-1">'
    + '<a title="C -> A"><path id="curve-1" d="M0 0" fill="none" stroke="black"/>'
    + '<polygon id="arrow-1" fill="black"/></a></g></g>'
    + '<g class="edge" id="edge-2"><title>B -> A</title><g id="a-edge-2">'
    + '<a title="B -> A"><path id="curve-2" d="M0 0" fill="none" stroke="black"/>'
    + '<polygon id="arrow-2" fill="black"/></a></g></g>'
    + '<g class="edge" id="edge-bad"><title>unparsable</title><g id="a-edge-bad">'
    + '<a><path id="curve-bad" d="M0 0" fill="none" stroke="black"/></a></g></g>'
    + '<g class="node" id="node-A"><title>A</title><g id="a-node-A">'
    + '<a id="anchor-A" title="A" href="https://example/A">'
    + '<ellipse id="shape-A" fill="white" stroke="black"/></a></g></g>'
    + '<g class="node" id="node-B"><title>B</title><g id="a-node-B">'
    + '<a id="anchor-B" title="B" href="https://example/B">'
    + '<ellipse id="shape-B" fill="white" stroke="black"/></a></g></g>'
    + '<g class="node" id="node-C"><title>C</title><g id="a-node-C">'
    + '<a id="anchor-C" title="C"><ellipse id="shape-C" fill="white" stroke="black"/></a></g></g>'
    + '</svg>';

  function stubHoverVizdom() {
    window.Vizdom = {
      DotParser: class {
        parse() {
          return {
            to_directed() { return this; },
            layout() { return this; },
            to_svg() { return { to_string: () => HOVER_SVG }; }
          };
        }
      }
    };
  }

  function hoverOver(element) {
    element.dispatchEvent(new window.MouseEvent('mouseover', {bubbles: true}));
  }

  function flagged(selector, state) {
    return [...document.querySelectorAll(selector)]
      .filter(el => el.classList.contains(state)).map(el => el.id);
  }

  beforeEach(() => {
    installThemeRadios('light', false);
    const graph = document.createElement('div');
    graph.id = 'classGraph';
    document.body.appendChild(graph);
    stubHoverVizdom();
  });

  afterEach(() => { delete window.Vizdom; delete window.matchMedia; });

  it('highlights the hovered edge and both endpoint nodes', async () => {
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    hoverOver(document.getElementById('curve-0'));
    expect(flagged('g.edge', 'rf-hover-edge')).toEqual(['edge-0']);
    expect(flagged('g.node', 'rf-hover-edge')).toEqual(['node-A', 'node-B']);
    // Nothing else is flagged, and no directional state leaks in.
    expect(flagged('g.edge', 'rf-hover-in')).toEqual([]);
    expect(flagged('g.edge', 'rf-hover-out')).toEqual([]);
    expect(document.getElementById('node-C').getAttribute('class')).toBe('node');
  });

  it('keeps the edge highlighted while the pointer moves within its shapes', async () => {
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    hoverOver(document.getElementById('curve-0'));
    hoverOver(document.getElementById('arrow-0'));
    expect(flagged('g.edge', 'rf-hover-edge')).toEqual(['edge-0']);
    expect(flagged('g.node', 'rf-hover-edge')).toEqual(['node-A', 'node-B']);
  });

  it('colors a hovered node\'s incoming and outgoing neighborhoods differently', async () => {
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    hoverOver(document.getElementById('shape-A'));
    // The hovered node carries the focus ring.
    expect(flagged('g.node', 'rf-hover-focus')).toEqual(['node-A']);
    // Incoming: C -> A and B -> A, with their source nodes, in green state.
    expect(flagged('g.edge', 'rf-hover-in')).toEqual(['edge-1', 'edge-2']);
    expect(flagged('g.node', 'rf-hover-in')).toEqual(['node-B', 'node-C']);
    // Outgoing: A -> B with its sink node, in blue state.
    expect(flagged('g.edge', 'rf-hover-out')).toEqual(['edge-0']);
    expect(flagged('g.node', 'rf-hover-out')).toEqual(['node-B']);
    // B is both a source (of B -> A) and a sink (of A -> B): a bidirectional
    // partner flagged with both states.
    expect(document.getElementById('node-B').classList.contains('rf-hover-in')).toBe(true);
    expect(document.getElementById('node-B').classList.contains('rf-hover-out')).toBe(true);
    // The edge whose title carries no " -> " never binds a highlight.
    expect(document.getElementById('edge-bad').getAttribute('class')).toBe('edge');
  });

  it('keeps red DOT relationship edges red while hovered and thickens them', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../app/globals.css'), 'utf8');
    expect(css).toMatch(/--graph-relationship-red:\s*red;/);
    for (const state of ['rf-hover-edge', 'rf-hover-in', 'rf-hover-out']) {
      const escapedState = state.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pathRule = css.match(
        new RegExp(`g\\.edge\\.${escapedState} path\\[stroke="red"\\][^\\{]*\\{([^}]*)\\}`)
      );
      const polygonRule = css.match(
        new RegExp(`g\\.edge\\.${escapedState} polygon\\[fill="red"\\][^\\{]*\\{([^}]*)\\}`)
      );
      expect(pathRule).toBeTruthy();
      expect(pathRule[1]).toMatch(/stroke:\s*var\(--graph-relationship-red\)/);
      expect(pathRule[1]).toMatch(/stroke-width:\s*2\.5px/);
      expect(polygonRule).toBeTruthy();
      expect(polygonRule[1]).toMatch(/stroke:\s*var\(--graph-relationship-red\)/);
      expect(polygonRule[1]).toMatch(/fill:\s*var\(--graph-relationship-red\)/);
    }
  });

  it('clears every state when the pointer moves onto the graph background', async () => {
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    hoverOver(document.getElementById('shape-A'));
    hoverOver(document.getElementById('graph-bg'));
    expect(flagged('g.edge', 'rf-hover-edge').length
      + flagged('g.edge', 'rf-hover-in').length
      + flagged('g.edge', 'rf-hover-out').length).toBe(0);
    expect(flagged('g.node', 'rf-hover-edge').length
      + flagged('g.node', 'rf-hover-in').length
      + flagged('g.node', 'rf-hover-out').length
      + flagged('g.node', 'rf-hover-focus').length).toBe(0);
  });

  it('clears every state when the pointer leaves the svg', async () => {
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    hoverOver(document.getElementById('curve-0'));
    document.querySelector('#classGraph svg')
      .dispatchEvent(new window.MouseEvent('mouseleave'));
    expect(flagged('g.edge', 'rf-hover-edge')).toEqual([]);
    expect(flagged('g.node', 'rf-hover-edge')).toEqual([]);
  });

  it('re-uses the node hover state on keyboard focus and clears on blur', async () => {
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    // Node anchors are real tab stops; focusing one flags the same state as
    // hovering (SC 2.1.1 parity for pointer-only affordances).
    document.getElementById('anchor-A')
      .dispatchEvent(new window.FocusEvent('focusin', {bubbles: true}));
    expect(flagged('g.node', 'rf-hover-focus')).toEqual(['node-A']);
    expect(flagged('g.edge', 'rf-hover-in')).toEqual(['edge-1', 'edge-2']);
    expect(flagged('g.edge', 'rf-hover-out')).toEqual(['edge-0']);

    document.getElementById('anchor-A')
      .dispatchEvent(new window.FocusEvent('focusout', {bubbles: true}));
    expect(flagged('g.node', 'rf-hover-focus')).toEqual([]);
    expect(flagged('g.edge', 'rf-hover-in')).toEqual([]);
    expect(flagged('g.edge', 'rf-hover-out')).toEqual([]);
  });

  it('re-binds the highlights after a theme redraw re-injects the svg', async () => {
    document.documentElement.removeAttribute('data-rf-theme-redraw-bound');
    bindThemeChartRedraw();
    await initWasmGraphs({ classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false } });
    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));

    // The freshly injected svg carries fresh listeners.
    hoverOver(document.querySelector('#classGraph svg #curve-1'));
    expect(flagged('g.edge', 'rf-hover-edge')).toEqual(['edge-1']);
    expect(flagged('g.node', 'rf-hover-edge')).toEqual(['node-A', 'node-C']);
  });
});

describe('popup cluster filtering (packages are noise)', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="overlay" id="overlay" style="display:none"></div>
      <div class="popup" id="popup-classGraph" style="display:none">
        <div id="graph-container-classGraph"></div>
      </div>`;
  });

  afterEach(() => {
    delete window.graphlibDot;
    delete window.graphology;
    delete window.Sigma;
    delete window.ForceGraph3D;
    delete window.SpriteText;
  });

  // graphlib-dot parses subgraphs as compound parents: every named subgraph
  // becomes a node with the contained nodes parented to it (and empty
  // subgraphs are pruned at parse time), so only actual subgraph ids ever
  // have children. The popups must drop those subgraph nodes while keeping
  // every node they contained and the edges between them — including
  // ordinary nodes whose ID merely starts with cluster_ (cluster_worker).
  function stubGraphlibWithCluster() {
    window.graphlibDot = {
      read: () => ({
        nodes: () => ['cluster_abc123', 'Alpha', 'Beta', 'cluster_worker'],
        node(id) {
            return id === 'cluster_abc123' ? {label: 'org.hjug.cbc'} : {label: id};
        },
        children: id => (id === 'cluster_abc123' ? ['Alpha', 'Beta'] : []),
        edges: () => [{v: 'Alpha', w: 'Beta'}, {v: 'cluster_worker', w: 'Beta'}],
        edge: e => (e.v === 'cluster_worker' ? {color: 'blue', weight: 7} : {color: 'red', weight: 2})
      })
    };
  }

  it('drops parsed subgraphs from the 2D sugiyama popup while keeping ordinary nodes', () => {
    stubGraphlibWithCluster();
    const addedNodes = [];
    const addedEdges = [];
    window.graphology = {
      Graph: class {
        addNode(id, attrs) { addedNodes.push({id, attrs}); }
        addEdge(v, w, attrs) { addedEdges.push({v, w, attrs}); }
        nodes() { return []; }
        forEachNeighbor() {}
        setNodeAttribute() {}
      }
    };
    const sigmaGraphs = [];
    window.Sigma = function (graph) {
      sigmaGraphs.push(graph);
      return {on() {}, setSetting() {}, scheduleRefresh() {}};
    };

    showPopup('popup-classGraph', 'graph-container-classGraph', 'ignored-by-stub');

    // the actual subgraph is dropped; the cluster_-prefixed ordinary node
    // and its edge are kept
    expect(addedNodes.map(n => n.id)).toEqual(['Alpha', 'Beta', 'cluster_worker']);
    expect(addedEdges).toEqual([
      {v: 'Alpha', w: 'Beta', attrs: {color: 'red', size: 1, type: 'arrow'}},
      {v: 'cluster_worker', w: 'Beta', attrs: {color: 'blue', size: 1, type: 'arrow'}}
    ]);
    expect(sigmaGraphs).toHaveLength(1);
  });

  it('drops parsed subgraphs from the 3D force-graph popup while keeping ordinary nodes', async () => {
    stubGraphlibWithCluster();
    window.SpriteText = function () {
      return {};
    };
    const capturedData = [];
    let nodeLabel;
    const chain = {};
    for (const method of [
      'graphData', 'nodeLabel', 'width', 'height', 'nodeThreeObject', 'linkColor',
      'linkWidth', 'linkDirectionalParticles', 'linkDirectionalParticleWidth',
      'onNodeHover', 'onLinkHover'
    ]) {
      chain[method] = function (arg) {
        if (method === 'graphData') capturedData.push(arg);
        if (method === 'nodeLabel') nodeLabel = arg;
        return this;
      };
    }
    window.ForceGraph3D = function () {
      return chain;
    };

    await createForceGraph('popup-classGraph', 'graph-container-classGraph', 'ignored-by-stub');

    // the actual subgraph is dropped; the cluster_-prefixed ordinary node
    // and its edge are kept
    expect(capturedData).toHaveLength(1);
    expect(capturedData[0].nodes.map(n => n.id)).toEqual(['Alpha', 'Beta', 'cluster_worker']);
    expect(capturedData[0].nodes.map(n => n.label)).toEqual(['Alpha', 'Beta', 'cluster_worker']);
    const [alpha, beta, worker] = capturedData[0].nodes;
    // Each link carries its resolved endpoint objects so the hover handlers
    // never depend on force-graph's ingestion-time source/target rewiring.
    expect(capturedData[0].links).toEqual([
      {source: 'Alpha', target: 'Beta', color: 'red', weight: 2, sourceNode: alpha, targetNode: beta},
      {source: 'cluster_worker', target: 'Beta', color: 'blue', weight: 7, sourceNode: worker, targetNode: beta}
    ]);
    expect(nodeLabel).toBeTypeOf('function');
    const hostileLabel = '<img src=x onerror=alert(1)>';
    const labelElement = nodeLabel({ label: hostileLabel });
    expect(labelElement.textContent).toBe(hostileLabel);
    expect(labelElement.querySelector('img')).toBeNull();
  });

  it('lays out a deep graph without recursive stack growth', () => {
    const count = 6000;
    const nodes = Array.from({ length: count }, (_, i) => `Node${i}`);
    const edges = Array.from({ length: count - 1 }, (_, i) => ({ v: nodes[i], w: nodes[i + 1] }));
    window.graphlibDot = {
      read: () => ({
        nodes: () => nodes,
        children: () => [],
        node: () => ({}),
        edges: () => edges,
        edge: () => ({})
      })
    };
    window.graphology = {
      Graph: class {
        adjacency = new Map(nodes.map(node => [node, []]));
        nodes() { return nodes; }
        addNode() {}
        addEdge(source, target) {
          this.adjacency.get(source).push(target);
          this.adjacency.get(target).push(source);
        }
        forEachNeighbor(node, callback) {
          this.adjacency.get(node).forEach(callback);
        }
        setNodeAttribute() {}
      }
    };
    window.Sigma = function () { return { on() {}, setSetting() {} }; };

    expect(() => showPopup('popup-classGraph', 'graph-container-classGraph', 'deep')).not.toThrow();
  });

  it('preserves the recursive depth-first layer order for cross edges', () => {
    const nodes = ['Root', 'First', 'Second'];
    const edges = [
      { v: 'Root', w: 'First' },
      { v: 'Root', w: 'Second' },
      { v: 'First', w: 'Second' }
    ];
    const positions = new Map();
    window.graphlibDot = {
      read: () => ({
        nodes: () => nodes,
        children: () => [],
        node: () => ({}),
        edges: () => edges,
        edge: () => ({})
      })
    };
    window.graphology = {
      Graph: class {
        adjacency = new Map(nodes.map(node => [node, []]));
        addNode() {}
        addEdge(source, target) {
          this.adjacency.get(source).push(target);
          this.adjacency.get(target).push(source);
        }
        nodes() { return nodes; }
        forEachNeighbor(node, callback) {
          this.adjacency.get(node).forEach(callback);
        }
        setNodeAttribute(node, key, value) {
          positions.set(`${node}:${key}`, value);
        }
      }
    };
    window.Sigma = function () { return { on() {}, setSetting() {} }; };

    showPopup('popup-classGraph', 'graph-container-classGraph', 'cross-edge');

    expect(positions.get('Root:y')).toBeCloseTo(0);
    expect(positions.get('First:y')).toBe(-100);
    expect(positions.get('Second:y')).toBe(-200);
  });
});

// The 3D force-graph popup carries the same directional hover model as the
// vizdom SVGs (hovered node amber, incoming green, outgoing blue, hovered
// link amber with both endpoints) — always on, its WebGL canvas always
// dark, the accents always the dark palette values. When nothing is
// highlighted, the DOT graph's own colors show: red removal links, white
// plain links, and the nodes' DOT colors on the sprite labels. Per-hover
// sprite recoloring touches only nodes whose state changed.
describe('createForceGraph hover highlights', () => {
  // Directed A->B, B->A (bidirectional pair), C->A: hovering A exercises
  // every state, including the both-in-and-out partner. A->B carries the
  // DOT color of a removal relationship (red); the others carry no DOT
  // color and fall back to white, like the real report DOT.
  function stubDirectedGraphlib() {
    window.graphlibDot = {
      read: () => ({
        nodes: () => ['A', 'B', 'C'],
        node: id => ({label: id}),
        children: () => [],
        edges: () => [{v: 'A', w: 'B'}, {v: 'B', w: 'A'}, {v: 'C', w: 'A'}],
        edge: e => (e.v === 'A' && e.w === 'B' ? {color: 'red', weight: 1} : {weight: 1})
      })
    };
  }

  function stubForceGraph() {
    const captured = { accessors: {}, chain: {} };
    for (const method of [
      'graphData', 'nodeLabel', 'width', 'height', 'nodeThreeObject', 'linkColor',
      'linkWidth', 'linkDirectionalParticles', 'linkDirectionalParticleWidth',
      'onNodeHover', 'onLinkHover'
    ]) {
      // force-graph accessors are dual getter/setters: calling with an
      // argument sets it (returning the chain), calling without returns the
      // current accessor — updateHighlight() relies on both forms.
      captured.chain[method] = function (arg) {
        if (arguments.length > 0) {
          captured.accessors[method] = arg;
          return this;
        }
        return captured.accessors[method];
      };
    }
    return captured;
  }

  beforeEach(() => {
    document.body.innerHTML = `
      <div class="overlay" id="overlay" style="display:none"></div>
      <div class="popup" id="popup-classGraph" style="display:none">
        <div id="graph-container-classGraph"></div>
      </div>`;
    stubDirectedGraphlib();
    window.SpriteText = function (label) {
      this.label = label;
      this.material = {};
    };
  });

  afterEach(() => {
    delete window.graphlibDot;
    delete window.ForceGraph3D;
    delete window.SpriteText;
  });

  async function buildGraph() {
    const captured = stubForceGraph();
    window.ForceGraph3D = function () {
      return captured.chain;
    };
    await createForceGraph('popup-classGraph', 'graph-container-classGraph', 'ignored-by-stub');
    return { captured, data: captured.accessors.graphData };
  }

  it('ships no palette toggle and rests on the DOT-specified colors', async () => {
    const { captured, data } = await buildGraph();
    // The toggle era is over: the enhanced palette is the only palette, so
    // no checkbox ships.
    expect(document.querySelector('#popup-classGraph .rf-enhanced-toggle')).toBeNull();
    // Hover highlighting is armed at popup build…
    expect(typeof captured.accessors.linkColor).toBe('function');
    expect(typeof captured.accessors.linkWidth).toBe('function');
    expect(typeof captured.accessors.linkDirectionalParticles).toBe('function');
    expect(typeof captured.accessors.onNodeHover).toBe('function');
    expect(typeof captured.accessors.onLinkHover).toBe('function');
    // …and the resting colors are the ones the DOT graph specifies: red
    // removal links, white uncolored links, thin, without particles.
    const [ab, ba] = data.links;
    expect(captured.accessors.linkColor(ab)).toBe('red');
    expect(captured.accessors.linkColor(ba)).toBe('white');
    expect(captured.accessors.linkWidth(ab)).toBe(1);
    expect(captured.accessors.linkDirectionalParticles(ab)).toBe(0);
    // The sprite labels render with their DOT colors.
    const sprite = captured.accessors.nodeThreeObject({ label: 'A', color: 'white' });
    expect(sprite.label).toBe('A');
    expect(sprite.color).toBe('white');
  });

  it('caches each node\'s sprite so hover recoloring mutates the live object', async () => {
    const { captured, data } = await buildGraph();
    const [a] = data.nodes;
    const spriteA = captured.accessors.nodeThreeObject(a);
    expect(captured.accessors.nodeThreeObject(a)).toBe(spriteA);
    expect(spriteA.label).toBe('A');
    expect(spriteA.color).toBe('white'); // DOT resting color until a hover flags it
  });

  it('splits a hovered node\'s directions with the dark palette accents', async () => {
    const { captured, data } = await buildGraph();
    const [a, b, c] = data.nodes;
    const [ab, ba, ca] = data.links;
    const spriteOf = node => captured.accessors.nodeThreeObject(node);
    const spriteA = spriteOf(a);
    const spriteB = spriteOf(b);
    const spriteC = spriteOf(c);

    captured.accessors.onNodeHover(a);
    // The hovered node takes the dark amber attention accent…
    expect(spriteA.color).toBe('#f0b95a');
    // …B is both an incoming source (of B->A) and an outgoing sink (of
    // A->B): the bidirectional partner, amber over either direction…
    expect(spriteB.color).toBe('#f0b95a');
    // …and C, only an incoming source, goes dark green.
    expect(spriteC.color).toBe('#7ee2a8');
    // Plain links follow the directional accents; the red removal link keeps
    // its color while still thickening and animating.
    expect(captured.accessors.linkColor(ba)).toBe('#7ee2a8');
    expect(captured.accessors.linkColor(ca)).toBe('#7ee2a8');
    expect(captured.accessors.linkColor(ab)).toBe('red');
    expect(captured.accessors.linkWidth(ab)).toBe(4);
    expect(captured.accessors.linkDirectionalParticles(ab)).toBe(4);

    captured.accessors.onNodeHover(b);
    expect(captured.accessors.linkColor(ab)).toBe('red');
    expect(captured.accessors.linkWidth(ab)).toBe(4);
  });

  it('restores the DOT-specified link colors when the hover clears', async () => {
    const { captured, data } = await buildGraph();
    const [a] = data.nodes;
    const [ab] = data.links;
    // Resting: the DOT colors — the red removal link, over the DOT-white
    // plain links pinned by the sibling test.
    expect(captured.accessors.linkColor(ab)).toBe('red');

    const spriteA = captured.accessors.nodeThreeObject(a);
    captured.accessors.onNodeHover(a);
    // Flagged: the removal link stays red while it thickens…
    expect(spriteA.color).toBe('#f0b95a');
    expect(captured.accessors.linkColor(ab)).toBe('red');
    // …and clearing the hover restores the DOT colors and the sprite's own.
    captured.accessors.onNodeHover(null);
    expect(spriteA.color).toBe('white');
    expect(captured.accessors.linkColor(ab)).toBe('red');
  });

  it('flags a hovered link and both endpoints while preserving a red link', async () => {
    const { captured, data } = await buildGraph();
    const [a, b] = data.nodes;
    const link = data.links[0]; // A -> B
    const spriteA = captured.accessors.nodeThreeObject(a);
    const spriteB = captured.accessors.nodeThreeObject(b);

    captured.accessors.onLinkHover(link);
    expect(spriteA.color).toBe('#f0b95a');
    expect(spriteB.color).toBe('#f0b95a');
    expect(captured.accessors.linkColor(link)).toBe('red');
    expect(captured.accessors.linkWidth(link)).toBe(4);
    expect(captured.accessors.linkDirectionalParticles(link)).toBe(4);
  });

  it('recolors only the sprites whose highlight state changed', async () => {
    // A counting sprite + an unconnected node pin that a hover never touches
    // sprites outside the (previous ∪ current) highlight set — the always-on
    // hover stays O(changed) instead of O(all sprites) per pointer move.
    window.SpriteText = function (label) {
      this.label = label;
      this.material = {};
      this.setColorCount = 0;
      this._color = null;
    };
    Object.defineProperty(window.SpriteText.prototype, 'color', {
      get() { return this._color; },
      set(value) {
        this.setColorCount += 1;
        this._color = value;
      }
    });
    // One extra node no edge touches.
    stubDirectedGraphlib();
    const innerRead = window.graphlibDot.read;
    window.graphlibDot.read = () => {
      const parsed = innerRead();
      return {
        ...parsed,
        nodes: () => [...parsed.nodes(), 'D'],
        node: id => ({label: id})
      };
    };
    const { captured, data } = await buildGraph();
    const [a, , , d] = data.nodes;
    const spriteA = captured.accessors.nodeThreeObject(a);
    const spriteD = captured.accessors.nodeThreeObject(d);
    expect(spriteA.setColorCount).toBe(1); // creation coloring only
    expect(spriteD.setColorCount).toBe(1);

    captured.accessors.onNodeHover(a);
    captured.accessors.onNodeHover(null);
    captured.accessors.onNodeHover(a);
    // The flagged node's sprite recolors on every state change…
    expect(spriteA.setColorCount).toBe(4);
    expect(spriteA.color).toBe('#f0b95a');
    // …while the unflagged node's sprite is never touched again.
    expect(spriteD.setColorCount).toBe(1);
    expect(spriteD.color).toBe('white');
  });
});

// The popups are canvas/WebGL drawn, so CSS cannot reach them: the accents
// live in JS (GRAPH_HOVER_ACCENTS) and must never drift from the
// --graph-hover-* palette declarations in app/globals.css that style the
// vizdom SVGs.
describe('popup hover accents mirror the CSS palette', () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../../app/globals.css'),
    'utf-8'
  );

  it('GRAPH_HOVER_ACCENTS match the --graph-hover-* declarations per palette', () => {
    // File order: the light :root block, then the two byte-identical dark
    // blocks — the theme-css guard pins the dark pair together, so each
    // role must resolve to [light, dark, dark].
    for (const [role, values] of [
      ['edge', ['#b45309', '#f0b95a', '#f0b95a']],
      ['in', ['#1e8449', '#7ee2a8', '#7ee2a8']],
      ['out', ['#2a6f97', '#8ed0fa', '#8ed0fa']]
    ]) {
      expect([...css.matchAll(new RegExp(`--graph-hover-${role}:\\s*(#[0-9a-f]{6})`, 'g'))]
        .map(match => match[1])).toEqual(values);
    }
    expect(GRAPH_HOVER_ACCENTS.light).toEqual({edge: '#b45309', in: '#1e8449', out: '#2a6f97'});
    expect(GRAPH_HOVER_ACCENTS.dark).toEqual({edge: '#f0b95a', in: '#7ee2a8', out: '#8ed0fa'});
  });
});

describe('showPopup sigma theme settings', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="overlay" id="overlay" style="display:none"></div>
      <div class="popup" id="popup-classGraph" style="display:none">
        <div id="graph-container-classGraph"></div>
      </div>`;
  });

  afterEach(() => {
    delete window.graphlibDot;
    delete window.graphology;
    delete window.Sigma;
    delete window.matchMedia;
  });

  // Installs the theme radios (which replace document.body.innerHTML) and
  // re-appends the popup DOM they wiped, so showPopup finds its overlay.
  function installRadiosAndPopup(mode, osPrefersDark) {
    installThemeRadios(mode, osPrefersDark);
    document.body.insertAdjacentHTML('beforeend', `
      <div class="overlay" id="overlay" style="display:none"></div>
      <div class="popup" id="popup-classGraph" style="display:none">
        <div id="graph-container-classGraph"></div>
      </div>`);
  }

  // Minimal widget stubs so showPopup reaches the Sigma constructor: an
  // empty graphlib-dot graph (the sugiyama layout then no-ops) and a Sigma
  // "constructor" recording its arguments and returning an instance stub
  // (handlers by event, settings installed via setSetting, refresh count).
  function stubSigmaStack() {
    const constructed = [];
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    window.graphology = {
      Graph: class {
        addNode() {}
        addEdge() {}
        nodes() { return []; }
        forEachNeighbor() {}
        setNodeAttribute() {}
      }
    };
    window.Sigma = function (graph, container, settings) {
      const entry = {
        graph, settings,
        instance: {
          handlers: {},
          installed: {},
          scheduledRefreshes: 0,
          getSetting(key) {
            if (key === 'labelColor') return { color: '#000000' };
            if (key === 'hoverRenderer') return entry.defaultHoverRenderer;
            return undefined;
          },
          on(event, handler) { this.handlers[event] = handler; },
          setSetting(key, value) { this.installed[key] = value; },
          scheduleRefresh() { this.scheduledRefreshes += 1; }
        }
      };
      entry.defaultHoverRenderer = () => {};
      constructed.push(entry);
      return entry.instance;
    };
    return constructed;
  }

  it('keeps the sigma defaults in light mode', () => {
    installRadiosAndPopup('light');
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    expect(constructed.length).toBe(1);
    expect(constructed[0].settings).toBeUndefined();
    expect(constructed[0].instance.installed.labelColor).toEqual({ color: '#000000' });
  });

  it('passes the dark legend text color and a hover renderer in dark mode', () => {
    installRadiosAndPopup('dark');
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    const settings = constructed[0].instance.installed;
    expect(settings.labelColor.color).toBe('#9fb0c0');
    expect(typeof settings.hoverRenderer).toBe('function');
  });

  it('updates and restores the sigma palette settings while the popup is open', () => {
    installRadiosAndPopup('light');
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    const instance = constructed[0].instance;
    const dark = document.getElementById('rf-theme-dark');
    dark.checked = true;
    dark.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(instance.installed.labelColor).toEqual({ color: '#9fb0c0' });
    expect(typeof instance.installed.hoverRenderer).toBe('function');

    hidePopup();
    expect(instance.installed.labelColor).toEqual({ color: '#000000' });
    expect(instance.installed.hoverRenderer).toBe(constructed[0].defaultHoverRenderer);
  });

  it('updates the active hover accents on a system theme change', () => {
    installRadiosAndPopup('system');
    let onChange;
    const media = { matches: false, addEventListener: (_, handler) => { onChange = handler; } };
    window.matchMedia = () => media;
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    const { instance, graph } = constructed[0];
    graph.edges = () => ['edge'];
    graph.extremities = () => ['source', 'hovered'];
    instance.handlers.enterNode({ node: 'hovered' });
    expect(instance.installed.nodeReducer('hovered', {}).color).toBe(GRAPH_HOVER_ACCENTS.light.edge);
    expect(instance.installed.edgeReducer('edge', {}).color).toBe(GRAPH_HOVER_ACCENTS.light.in);

    media.matches = true;
    onChange();
    expect(instance.installed.nodeReducer('hovered', {}).color).toBe(GRAPH_HOVER_ACCENTS.dark.edge);
    expect(instance.installed.edgeReducer('edge', {}).color).toBe(GRAPH_HOVER_ACCENTS.dark.in);
  });

  it('resolves the dark settings for the system radio when the OS prefers dark', () => {
    installRadiosAndPopup('system', true);
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    expect(constructed[0].instance.installed.labelColor.color).toBe('#9fb0c0');
  });

  it('draws the hover box in the dark popup surface with light label text', () => {
    installRadiosAndPopup('dark');
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    // Representative resolved settings, as sigma's resolveSettings merges the
    // popup partial over its DEFAULT_SETTINGS (labelSize 14, Arial, normal).
    const resolved = {
      labelSize: 14,
      labelFont: 'Arial',
      labelWeight: 'normal',
      ...constructed[0].instance.installed
    };

    const fills = [];
    const drawn = [];
    const coords = [];
    const context = {
      font: '',
      shadowOffsetX: 0, shadowOffsetY: 0, shadowBlur: 0, shadowColor: '',
      measureText: () => ({ width: 42 }),
      beginPath() {}, closePath() {},
      moveTo: (...args) => coords.push(...args),
      lineTo: (...args) => coords.push(...args),
      arc: (...args) => coords.push(...args),
      fill() { drawn.push({ op: 'fill', color: fills[fills.length - 1] }); },
      fillText(text, ...args) {
        drawn.push({ op: 'text', text, color: fills[fills.length - 1] });
        coords.push(...args);
      },
      set fillStyle(value) { fills.push(value); },
      get fillStyle() { return fills[fills.length - 1]; }
    };
    resolved.hoverRenderer(context, { x: 10, y: 20, size: 5, label: 'Foo' }, resolved);
    // The label-box geometry must be finite everywhere (NaN coordinates would
    // silently skip painting the box and the label).
    expect(coords.length).toBeGreaterThan(0);
    expect(coords.every(Number.isFinite)).toBe(true);
    // The label font comes from the resolved label settings.
    expect(context.font).toBe('normal 14px Arial');
    // The hovered node's label box fills with the dark --card-bg surface…
    expect(drawn.some(d => d.op === 'fill' && d.color === '#1a2330')).toBe(true);
    // …and its text uses the dark chart legend color (>= 4.5:1 on it).
    expect(drawn.some(d => d.op === 'text' && d.text === 'Foo' && d.color === '#9fb0c0')).toBe(true);
  });

  it('keeps the dark sigma label readable on the dark hover box (>= 4.5:1)', () => {
    // #1a2330 is the dark palette's --card-bg (the popup surface) in
    // app/globals.css; #9fb0c0 is CHART_LEGEND_TEXT.dark.
    expect(contrastAgainst('#9fb0c0', [0x1a, 0x23, 0x30])).toBeGreaterThanOrEqual(4.5);
  });

  it('falls back to sigma defaults for the system radio when the OS prefers light', () => {
    installRadiosAndPopup('system', false);
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    expect(constructed[0].settings).toBeUndefined();
  });

  it('binds the directional hover highlighting onto the sigma instance', () => {
    installRadiosAndPopup('light');
    const constructed = stubSigmaStack();
    showPopup('popup-classGraph', 'graph-container-classGraph', 'strict digraph G {}');
    const instance = constructed[0].instance;
    expect(typeof instance.handlers.enterNode).toBe('function');
    expect(typeof instance.handlers.leaveNode).toBe('function');
    expect(typeof instance.installed.nodeReducer).toBe('function');
    expect(typeof instance.installed.edgeReducer).toBe('function');
  });
});

describe('bindSigmaHoverHighlight', () => {
  // A stub directed graphology graph: A->B, B->A (a bidirectional pair),
  // A->C and B->D (unrelated to A). Hovering A flags eBA + node B green
  // (incoming), eAB + node B / eAC + node C blue (outgoing); node B holds
  // both states and takes the amber attention accent — mirroring the vizdom
  // rf-hover-* model. The 2D popup is canvas-drawn, so the accents resolve
  // from the active palette like CHART_LEGEND_TEXT.
  function stubHoverGraph(overrides = {}) {
    return {
      edges(node) {
        return ({A: ['eAB', 'eBA', 'eAC'], B: ['eAB', 'eBA', 'eBD'], C: ['eAC'], D: ['eBD']})[node] || [];
      },
      extremities(edge) {
        return ({eAB: ['A', 'B'], eBA: ['B', 'A'], eAC: ['A', 'C'], eBD: ['B', 'D']})[edge];
      },
      ...overrides
    };
  }

  function stubSigmaInstance() {
    const instance = {
      handlers: {},
      installed: {},
      scheduledRefreshes: 0,
      on(event, handler) { instance.handlers[event] = handler; },
      setSetting(key, value) { instance.installed[key] = value; },
      scheduleRefresh() { instance.scheduledRefreshes += 1; },
      fire(event, payload) { instance.handlers[event](payload); }
    };
    return instance;
  }

  it('splits incoming and outgoing neighborhoods around the hovered node (light accents)', () => {
    installThemeRadios('light');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph());
    instance.fire('enterNode', { node: 'A' });
    expect(instance.scheduledRefreshes).toBe(1);

    // The hovered node fills with the amber attention accent…
    expect(instance.installed.nodeReducer('A', { label: 'A', size: 5 }))
      .toEqual({ label: 'A', size: 5, color: '#b45309', highlighted: true });
    // …B is both an incoming source and an outgoing sink: amber…
    expect(instance.installed.nodeReducer('B', { label: 'B', size: 5 }).color).toBe('#b45309');
    // …C is only an outgoing sink: blue…
    expect(instance.installed.nodeReducer('C', { label: 'C', size: 5 }).color).toBe('#2a6f97');
    // …and untouched nodes keep their display data.
    const stranger = { label: 'D', size: 5 };
    expect(instance.installed.nodeReducer('D', stranger)).toBe(stranger);

    // Incoming edges fill green and thicken, outgoing edges fill blue…
    expect(instance.installed.edgeReducer('eBA', { size: 1, color: 'black' }))
      .toEqual({ size: 3, color: '#1e8449' });
    expect(instance.installed.edgeReducer('eAB', { size: 1, color: 'black' }))
      .toEqual({ size: 3, color: '#2a6f97' });
    expect(instance.installed.edgeReducer('eAC', { size: 1, color: 'black' }))
      .toEqual({ size: 3, color: '#2a6f97' });
    expect(instance.installed.edgeReducer('eBA', { size: 1, color: 'red' }))
      .toEqual({ size: 3, color: 'red' });
    expect(instance.installed.edgeReducer('eAC', { size: 1, color: 'red' }))
      .toEqual({ size: 3, color: 'red' });
    // …while unrelated edges keep their display data.
    const unrelated = { size: 1, color: 'black' };
    expect(instance.installed.edgeReducer('eBD', unrelated)).toBe(unrelated);
  });

  it('resolves the dark accents while the dark palette is active', () => {
    installThemeRadios('dark');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph());
    instance.fire('enterNode', { node: 'A' });
    expect(instance.installed.nodeReducer('A', { label: 'A', size: 5 }).color).toBe('#f0b95a');
    expect(instance.installed.nodeReducer('C', { label: 'C', size: 5 }).color).toBe('#8ed0fa');
    expect(instance.installed.edgeReducer('eBA', { size: 1 }).color).toBe('#7ee2a8');
    expect(instance.installed.edgeReducer('eAC', { size: 1 }).color).toBe('#8ed0fa');
  });

  it('counts a self-loop as incoming without derailing the focus state', () => {
    installThemeRadios('light');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph({
      edges: node => (node === 'A' ? ['eAA'] : []),
      extremities: () => ['A', 'A']
    }));
    instance.fire('enterNode', { node: 'A' });
    expect(instance.installed.nodeReducer('A', { label: 'A', size: 5 }).color).toBe('#b45309');
    expect(instance.installed.edgeReducer('eAA', { size: 1 }).color).toBe('#1e8449');
  });

  it('clears the highlighting when the node is left', () => {
    installThemeRadios('light');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph());
    instance.fire('enterNode', { node: 'A' });
    instance.fire('leaveNode', {});
    expect(instance.scheduledRefreshes).toBe(2);

    const nodeData = { label: 'B', size: 5 };
    const edgeData = { size: 1, color: 'black' };
    expect(instance.installed.nodeReducer('B', nodeData)).toBe(nodeData);
    expect(instance.installed.edgeReducer('eAB', edgeData)).toBe(edgeData);
  });

  it('re-populates cleanly when hopping straight from one node to another', () => {
    installThemeRadios('light');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph());
    instance.fire('enterNode', { node: 'A' });
    instance.fire('enterNode', { node: 'B' });

    // Highlighting follows B: eAB is incoming (A is its green source), eBA
    // is outgoing (A is its blue sink — and holds both states again), and
    // eBD is outgoing with its blue sink D. C drops out entirely.
    expect(instance.installed.nodeReducer('A', { label: 'A', size: 5 }).color).toBe('#b45309');
    expect(instance.installed.nodeReducer('C', { label: 'C', size: 5 }).color).toBeUndefined();
    expect(instance.installed.edgeReducer('eAB', { size: 1 }).color).toBe('#1e8449');
    expect(instance.installed.edgeReducer('eBD', { size: 1 }).color).toBe('#2a6f97');
    const dropped = { size: 1, color: 'black' };
    expect(instance.installed.edgeReducer('eAC', dropped)).toBe(dropped);
  });

  it('ignores leave events when nothing is highlighted', () => {
    installThemeRadios('light');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph());
    instance.fire('leaveNode', {});
    expect(instance.scheduledRefreshes).toBe(0);
  });

  it('ignores enter payloads without a node', () => {
    installThemeRadios('light');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph());
    instance.fire('enterNode', {});
    expect(instance.scheduledRefreshes).toBe(0);
    const data = { label: 'B', size: 5 };
    expect(instance.installed.nodeReducer('B', data)).toBe(data);
  });

  it('tolerates graphs without the edges or extremities APIs', () => {
    installThemeRadios('light');
    const instance = stubSigmaInstance();
    bindSigmaHoverHighlight(instance, stubHoverGraph({ edges: undefined }));
    instance.fire('enterNode', { node: 'A' });
    // The focus node still fills; nothing throws.
    expect(instance.installed.nodeReducer('A', { label: 'A', size: 5 }).color).toBe('#b45309');

    const bare = stubSigmaInstance();
    bindSigmaHoverHighlight(bare, stubHoverGraph({ extremities: undefined }));
    bare.fire('enterNode', { node: 'A' });
    expect(bare.installed.nodeReducer('A', { label: 'A', size: 5 }).color).toBe('#b45309');
    const edgeData = { size: 1, color: 'black' };
    expect(bare.installed.edgeReducer('eAB', edgeData)).toBe(edgeData);
  });

  it('does not throw for a missing sigma, event-less sigma or missing graph', () => {
    expect(() => bindSigmaHoverHighlight(null, stubHoverGraph())).not.toThrow();
    expect(() => bindSigmaHoverHighlight({ scheduleRefresh() {} }, stubHoverGraph())).not.toThrow();
    expect(() => bindSigmaHoverHighlight(stubSigmaInstance(), null)).not.toThrow();
  });
});

describe('bindPopupHandlers (template uses data attributes, no inline handlers)', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <main id="app">
        <div data-rf-widget-status role="status"></div>
        <div class="overlay" id="overlay" data-popup-close="true" style="display:none"></div>
        <button type="button" data-popup-2d data-popup="popup-classGraph"
                data-container="graph-container-classGraph" data-dot-var="classGraph_dot">2D</button>
        <button type="button" data-popup-3d data-popup="popup-classGraph"
                data-container="graph-container-classGraph" data-dot-var="classGraph_dot">3D</button>
        <div class="popup" id="popup-classGraph" style="display:none">
          <span class="close-btn" data-popup-close="true">&times;</span>
          <div id="graph-container-classGraph"></div>
        </div>
      </main>`;
    window.classGraph_dot = 'strict digraph G {}';
  });

  it('opens a popup when a 2D button is clicked', () => {
    bindPopupHandlers(document.getElementById('app'));
    document.querySelector('[data-popup-2d]').click();
    expect(document.getElementById('overlay').style.display).toBe('block');
    expect(document.getElementById('popup-classGraph').style.display).toBe('block');
  });

  it('closes popups from the close button and the overlay', () => {
    bindPopupHandlers(document.getElementById('app'));
    document.querySelector('[data-popup-2d]').click();
    document.querySelector('.close-btn').click();
    expect(document.getElementById('popup-classGraph').style.display).toBe('none');

    document.querySelector('[data-popup-2d]').click();
    document.getElementById('overlay').click();
    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
  });

  it('announces unavailable graph data without opening an empty popup', () => {
    delete window.classGraph_dot;
    bindPopupHandlers(document.getElementById('app'));

    expect(() => document.querySelector('[data-popup-2d]').click()).not.toThrow();
    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
    expect(document.querySelector('[data-rf-widget-notice]')).not.toBeNull();
  });

  it('supersedes a pending 3D request when a later graph click has no DOT', async () => {
    let resolveWidget;
    window.rfForceGraphReady = new Promise(resolve => { resolveWidget = resolve; });
    const pending = createForceGraph(
      'popup-classGraph',
      'graph-container-classGraph',
      'strict digraph G {}'
    );

    delete window.classGraph_dot;
    bindPopupHandlers(document.getElementById('app'));
    document.querySelector('[data-popup-3d]').click();

    window.ForceGraph3D = function () {
      return new Proxy({}, { get: () => function () { return this; } });
    };
    window.graphlibDot = { read: () => ({ nodes: () => [], edges: () => [] }) };
    window.SpriteText = function () {};
    resolveWidget(window.ForceGraph3D);
    await pending;

    expect(document.getElementById('popup-classGraph').style.display).toBe('none');
  });

  it('does not throw when buttons reference unknown popups', () => {
    document.body.innerHTML = '<main id="app"><button type="button" data-popup-2d data-popup="missing" data-container="missing" data-dot-var="nope">x</button></main>';
    bindPopupHandlers(document.getElementById('app'));
    expect(() => document.querySelector('button').click()).not.toThrow();
  });
});

describe('stateful DOM preservation across table-state re-renders', () => {
  const data = {
    disharmonies: [
      { anchorId: 'GOD', title: 'God Classes', chart: { bubbles: [{ x: 1, y: 1, r: 3 }] } },
      { anchorId: 'BRAIN', title: 'Brain Methods' } // no chart: not stateful
    ],
    classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false },
    packageMap: { hierarchy: packageHierarchy, dotThresholdExceeded: false, hasEdges: true },
    classCycles: { largestCycle: { cycleIdentifier: 'cycle_0', hierarchy: cycleHierarchy, dotThresholdExceeded: false } }
  };

  describe('statefulElementIds', () => {
    it('lists chart canvases and rendered graph containers only', () => {
      expect(statefulElementIds(data)).toEqual([
        'chart_GOD', 'classGraph', 'packageGraph', 'cycle_0'
      ]);
    });

    it('skips graphs whose dot threshold was exceeded or which lack edges', () => {
      expect(statefulElementIds({
        classMap: { hierarchy: classHierarchy, dotThresholdExceeded: true },
        packageMap: { hierarchy: packageHierarchy, dotThresholdExceeded: false, hasEdges: false },
        classCycles: { largestCycle: { cycleIdentifier: 'cycle_0', dotThresholdExceeded: true } }
      })).toEqual([]);
    });

    it('tolerates a report without any graphs or charts', () => {
      expect(statefulElementIds({})).toEqual([]);
    });
  });

  describe('stashStatefulDom + graftStatefulDom', () => {
    function buildReport() {
      document.body.innerHTML = `
        <main id="app">
          <canvas id="chart_GOD" width="640" height="320"></canvas>
          <div id="classGraph"><svg class="fullscreen-svg"><g/></svg></div>
          <div id="packageGraph"><svg class="fullscreen-svg"><g/></svg></div>
          <div id="cycle_0"></div>
        </main>`;
      return document.getElementById('app');
    }

    it('stashes the live nodes and grafts them back into a fresh render', () => {
      const oldRoot = buildReport();
      const liveCanvas = oldRoot.querySelector('#chart_GOD');
      const liveGraph = oldRoot.querySelector('#classGraph');
      const stash = stashStatefulDom(oldRoot, data);

      // Simulate the innerHTML re-render: same markup, fresh nodes.
      buildReport();
      const newRoot = document.getElementById('app');
      expect(newRoot.querySelector('#chart_GOD')).not.toBe(liveCanvas);

      graftStatefulDom(newRoot, stash);
      expect(newRoot.querySelector('#chart_GOD')).toBe(liveCanvas);
      expect(newRoot.querySelector('#classGraph')).toBe(liveGraph);
      // The rendered SVG content travels with the grafted node.
      expect(newRoot.querySelector('#classGraph svg')).not.toBeNull();
    });

    it('ignores stateful ids that are absent from the old tree', () => {
      document.body.innerHTML = '<main id="app"><div id="classGraph"></div></main>';
      const stash = stashStatefulDom(document.getElementById('app'), data);
      expect(stash.size).toBe(1);

      buildReport();
      const newRoot = document.getElementById('app');
      const freshCanvas = newRoot.querySelector('#chart_GOD');
      graftStatefulDom(newRoot, stash);
      // Nothing stashed for chart_GOD: the fresh placeholder stays.
      expect(newRoot.querySelector('#chart_GOD')).toBe(freshCanvas);
      expect(newRoot.querySelector('#classGraph').childNodes.length).toBe(0);
    });

    it('leaves the new tree untouched for stashed ids without a placeholder', () => {
      const oldRoot = buildReport();
      const stash = stashStatefulDom(oldRoot, data);
      document.body.innerHTML = '<main id="app"><section>shrunk report</section></main>';
      const newRoot = document.getElementById('app');
      graftStatefulDom(newRoot, stash);
      expect(newRoot.textContent).toContain('shrunk report');
      expect(newRoot.querySelector('#chart_GOD')).toBeNull();
    });
  });
});

describe('report section menu links', () => {
  const originalScrollIntoView = window.Element.prototype.scrollIntoView;
  let scrolledTo;
  let preventedByHandler;
  /**
   * Records whether the delegated handler canceled a click, then prevents jsdom
   * from scheduling anchor navigation that could leak into subsequent tests.
   *
   * @param {MouseEvent} event - Click observed after the report handler runs.
   * @returns {void}
   */
  const defaultObserver = event => {
    preventedByHandler = event.defaultPrevented;
    event.preventDefault();
  };

  beforeEach(() => {
    scrolledTo = [];
    preventedByHandler = null;
    window.Element.prototype.scrollIntoView = function () { scrolledTo.push(this.id); };
    document.body.innerHTML = `
      <main id="app">
        <a href="#outside">Outside the report root</a>
        <div id="report-root">
          <nav aria-label="Report sections">
            <a href="#CLASSMAP">Class Map</a>
            <a href="#GOD">God Classes</a>
            <a href="#MISSING">Missing section</a>
          </nav>
          <h2 id="CLASSMAP">Class Map</h2>
          <h3 id="GOD">God Classes</h3>
        </div>
      </main>`;
    history.replaceState(null, '', '/refactorfirst/refactorfirst/');
    document.body.addEventListener('click', defaultObserver);
  });

  afterEach(() => {
    document.body.removeEventListener('click', defaultObserver);
    window.Element.prototype.scrollIntoView = originalScrollIntoView;
    history.replaceState(null, '', '/');
  });

  it('scrolls the referenced section into view and moves focus when a menu link is clicked', () => {
    bindSectionNavLinks(document.getElementById('report-root'));
    document.querySelector('a[href="#GOD"]').click();
    expect(scrolledTo).toEqual(['GOD']);
    expect(window.location.hash).toBe('#GOD');
    // Keyboard users continue from the selected section (native fragment
    // navigation moves the sequential focus starting point too).
    const target = document.getElementById('GOD');
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute('tabindex')).toBe('-1');
    target.blur();
    expect(target.hasAttribute('tabindex')).toBe(false);
  });

  it('scrolls again when the link is clicked while its hash is already current', () => {
    // Native fragment navigation is a no-op when the URL already has the
    // fragment, so the handler must scroll explicitly every time.
    history.replaceState(null, '', '/refactorfirst/refactorfirst/#GOD');
    bindSectionNavLinks(document.getElementById('report-root'));
    document.querySelector('a[href="#GOD"]').click();
    expect(scrolledTo).toEqual(['GOD']);
  });

  it('survives report re-renders and binds only once', () => {
    // Table interactions re-render the report with innerHTML; the delegated
    // listener on the persistent container must keep working on fresh nodes.
    const root = document.getElementById('report-root');
    bindSectionNavLinks(root);
    bindSectionNavLinks(root); // re-render/effect re-run must not double-bind
    root.innerHTML = `
      <nav aria-label="Report sections"><a href="#CLASSMAP">Class Map</a></nav>
      <h2 id="CLASSMAP">Class Map</h2>`;
    root.querySelector('a[href="#CLASSMAP"]').click();
    expect(scrolledTo).toEqual(['CLASSMAP']);
  });

  it('ignores clicks outside the report root', () => {
    bindSectionNavLinks(document.getElementById('report-root'));
    document.querySelector('a[href="#outside"]').click();
    expect(preventedByHandler).toBe(false);
    expect(scrolledTo).toEqual([]);
  });

  it('leaves links pointing at missing sections to default navigation', () => {
    bindSectionNavLinks(document.getElementById('report-root'));
    const link = document.querySelector('a[href="#MISSING"]');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(preventedByHandler).toBe(false);
    expect(scrolledTo).toEqual([]);
  });

  it('leaves fragment links with an explicit destination to default navigation', () => {
    bindSectionNavLinks(document.getElementById('report-root'));
    const link = document.querySelector('a[href="#GOD"]');
    for (const destination of ['_blank', '_parent', '_top', 'report-window', '']) {
      link.setAttribute('target', destination);
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(preventedByHandler).toBe(false);
      expect(scrolledTo).toEqual([]);
      expect(window.location.hash).toBe('');
    }

    link.setAttribute('target', '_self');
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(preventedByHandler).toBe(true);
    expect(scrolledTo).toEqual(['GOD']);
    expect(window.location.hash).toBe('#GOD');
  });

  it('preserves modified clicks (Ctrl/Cmd/Shift) so new-tab gestures still work', () => {
    bindSectionNavLinks(document.getElementById('report-root'));
    const link = document.querySelector('a[href="#GOD"]');
    for (const mods of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...mods });
      link.dispatchEvent(event);
      expect(preventedByHandler).toBe(false);
    }
    expect(scrolledTo).toEqual([]);
    expect(window.location.hash).toBe('');
  });

  it('scrolls to the section referenced by the initial URL hash', () => {
    // The report renders asynchronously, so the browser cannot honour the
    // fragment at load time; enhanceReport must scroll once rendered.
    history.replaceState(null, '', '/refactorfirst/refactorfirst/#CLASSMAP');
    scrollToSectionHash(window.location.hash);
    expect(scrolledTo).toEqual(['CLASSMAP']);
  });

  it('falls back to a decoded fragment when the literal ID is absent', () => {
    const target = document.createElement('h2');
    target.id = 'Space Name';
    document.getElementById('report-root').append(target);

    scrollToSectionHash('#Space%20Name');
    expect(scrolledTo).toEqual(['Space Name']);
  });

  it('prefers a literal ID over the decoded fragment', () => {
    const root = document.getElementById('report-root');
    for (const id of ['Space%20Name', 'Space Name']) {
      const target = document.createElement('h2');
      target.id = id;
      root.append(target);
    }

    scrollToSectionHash('#Space%20Name');
    expect(scrolledTo).toEqual(['Space%20Name']);
  });

  it('handles malformed encoding after checking for a literal ID', () => {
    const target = document.createElement('h2');
    target.id = 'bad%ZZ';
    document.getElementById('report-root').append(target);

    scrollToSectionHash('#bad%ZZ');
    target.remove();
    expect(() => scrollToSectionHash('#bad%ZZ')).not.toThrow();
    expect(scrolledTo).toEqual(['bad%ZZ']);
  });

  it('does nothing for an empty, bare or unknown hash', () => {
    scrollToSectionHash('');
    scrollToSectionHash('#');
    scrollToSectionHash('#NOPE');
    expect(scrolledTo).toEqual([]);
  });
});

describe('enhanceReport', () => {
  it('exposes dots, wires popup globals and initializes charts', async () => {
    document.body.innerHTML = `
      <main id="app">
        <div class="overlay" id="overlay" style="display:none"></div>
        <div class="popup" id="popup-classGraph" style="display:none">
          <div id="graph-container-classGraph"></div>
        </div>
        <canvas id="chart_GOD"></canvas>
      </main>`;
    // exposeGraphDots synthesizes per active palette; pin light (no radios
    // in this DOM, no matchMedia stub) so the expectation is deterministic.
    delete window.matchMedia;
    const created = [];
    window.Chart = function (ctx, config) { created.push(config); };
    const data = {
      project: { name: 'Demo' },
      classMap: { hierarchy: classHierarchy, dotThresholdExceeded: true },
      disharmonies: [
        { anchorId: 'GOD', title: 'God Classes', chart: { bubbles: [{ x: 1, y: 1, r: 3 }] } }
      ]
    };
    await enhanceReport(document.getElementById('app'), data);

    expect(window.classGraph_dot).toBe(lightDot(classHierarchy));
    expect(typeof window.showPopup).toBe('function');
    expect(typeof window.hidePopup).toBe('function');
    expect(typeof window.createForceGraph).toBe('function');
    expect(created.length).toBe(1);
    // Charts must redraw when the theme radios change (legend contrast);
    // binding is idempotent across enhanceReport runs.
    expect(document.documentElement.hasAttribute('data-rf-theme-redraw-bound')).toBe(true);
    delete window.Chart;
  });

  it('skips chart and graph initialization when their widgets are not ready', async () => {
    document.body.innerHTML = `
      <main id="app">
        <div class="overlay" id="overlay" style="display:none"></div>
        <div class="popup" id="popup-classGraph" style="display:none">
          <div id="graph-container-classGraph"></div>
        </div>
        <div id="classGraph"></div>
        <canvas id="chart_GOD"></canvas>
      </main>`;
    delete window.matchMedia;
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
                to_svg: () => ({ to_string: () => '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>' })
              })
            })
          };
        }
      }
    };
    const data = {
      project: { name: 'Demo' },
      classMap: { hierarchy: classHierarchy, dotThresholdExceeded: false },
      disharmonies: [
        { anchorId: 'GOD', title: 'God Classes', chart: { bubbles: [{ x: 1, y: 1, r: 3 }] } }
      ]
    };
    // The report shell renders before the CDN widgets arrive: charts and
    // graphs are deferred to their widget-readiness callbacks, so a
    // not-ready widget must not trigger (or warn about) initialization.
    await enhanceReport(document.getElementById('app'), data, { charts: false, graphs: false });
    expect(created.length).toBe(0);
    expect(parsed.length).toBe(0);
    // The shell work still runs: popup globals and the synthesized DOT.
    expect(typeof window.showPopup).toBe('function');
    expect(window.classGraph_dot).toBe(lightDot(classHierarchy));
    delete window.Chart;
  });

  it('binds section menu links and scrolls to the initial URL hash', async () => {
    const originalScrollIntoView = window.Element.prototype.scrollIntoView;
    const scrolledTo = [];
    window.Element.prototype.scrollIntoView = function () { scrolledTo.push(this.id); };
    try {
      document.body.innerHTML = `
        <main id="app">
          <div id="report-root">
            <nav aria-label="Report sections">
              <a href="#CLASSMAP">Class Map</a>
            </nav>
            <h2 id="CLASSMAP">Class Map</h2>
          </div>
        </main>`;
      history.replaceState(null, '', '/refactorfirst/refactorfirst/#CLASSMAP');

      await enhanceReport(document.getElementById('report-root'), { project: { name: 'Demo' } });
      expect(scrolledTo).toContain('CLASSMAP');

      document.querySelector('a[href="#CLASSMAP"]').click();
      expect(scrolledTo.filter(id => id === 'CLASSMAP').length).toBe(2);
      expect(window.location.hash).toBe('#CLASSMAP');
      expect(document.activeElement).toBe(document.getElementById('CLASSMAP'));
    } finally {
      window.Element.prototype.scrollIntoView = originalScrollIntoView;
      history.replaceState(null, '', '/');
    }
  });

  it('scrolls to the initial URL hash only once per report root', async () => {
    const originalScrollIntoView = window.Element.prototype.scrollIntoView;
    const scrolledTo = [];
    window.Element.prototype.scrollIntoView = function () { scrolledTo.push(this.id); };
    try {
      document.body.innerHTML = `
        <main id="app">
          <div id="report-root">
            <nav aria-label="Report sections">
              <a href="#CLASSMAP">Class Map</a>
            </nav>
            <h2 id="CLASSMAP">Class Map</h2>
          </div>
        </main>`;
      history.replaceState(null, '', '/refactorfirst/refactorfirst/#CLASSMAP');
      const root = document.getElementById('report-root');

      await enhanceReport(root, { project: { name: 'Demo' } });
      expect(scrolledTo).toEqual(['CLASSMAP']);

      // Later enhancements (retry, refetch, branch switch) must preserve
      // the user's scroll position instead of jumping back to the fragment.
      scrolledTo.length = 0;
      await enhanceReport(root, { project: { name: 'Demo' } });
      expect(scrolledTo).toEqual([]);

      // ...while the menu links keep navigating to sections afterwards.
      document.querySelector('a[href="#CLASSMAP"]').click();
      expect(scrolledTo).toEqual(['CLASSMAP']);
    } finally {
      window.Element.prototype.scrollIntoView = originalScrollIntoView;
      history.replaceState(null, '', '/');
    }
  });
});
