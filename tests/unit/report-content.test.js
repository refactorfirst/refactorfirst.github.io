import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

import { prepareReportData, renderTemplate } from '../../lib/renderer.js';

const ROOT = path.join(import.meta.dir, '../..');
const template = readFileSync(
  path.join(ROOT, 'assets/refactor-first-report.mustache'),
  'utf8'
);
const fixture = JSON.parse(
  readFileSync(path.join(ROOT, 'tests/fixtures/junit4-report.json'), 'utf8')
);

function findingRow(className, sourcePath, priority, commitCount) {
  return {
    cells: [
      { content: className, align: 'left', path: sourcePath },
      { content: String(priority), align: 'right' },
      { content: String(commitCount), align: 'right' }
    ]
  };
}

function finding(overrides = {}) {
  return {
    title: 'God Classes',
    type: 'God Class',
    anchorId: 'GOD',
    methodLevel: false,
    table: {
      headers: ['Class', 'Priority', 'Commit Count'],
      rows: [findingRow('A.java', 'src/A.java', 1, 90)]
    },
    ...overrides
  };
}

describe('upstream report content view model', () => {
  it('derives counters, cycle counts and per-kind finding counts from the JSON', () => {
    const prepared = prepareReportData({
      project: { hasAnyDisharmony: true },
      classMap: { classCount: 20 },
      packageMap: { classCount: 4 },
      classCycles: { hasCycles: true, summary: [{}, {}] },
      packageRelationshipsToRemove: {
        hasRelationships: true,
        cycleCount: 3,
        relationships: []
      },
      disharmonies: [
        finding(),
        finding({
          title: 'Brain Methods',
          type: 'Brain Method',
          anchorId: 'BRAIN_METHOD',
          methodLevel: true,
          table: {
            headers: ['Class', 'Priority', 'Commit Count'],
            rows: [
              findingRow('A.java', 'src/A.java', 1, 20),
              findingRow('A.java', 'src/A.java', 2, 10)
            ]
          }
        })
      ]
    });

    expect(prepared.hasPageParts).toBe(true);
    expect(prepared.summary).toEqual({
      classCount: 20,
      packageCount: 4,
      hasKinds: true,
      kinds: [
        expect.objectContaining({
          anchorId: 'CYCLES', name: 'Class cycles', countText: '2 cycles',
          family: 'cycle', icon: 'ring', hasShape: false
        }),
        expect.objectContaining({
          anchorId: 'PACKAGEEDGES', name: 'Package cycles', countText: '3 cycles',
          family: 'cycle', icon: 'ring'
        }),
        expect.objectContaining({
          anchorId: 'GOD', name: 'God Class', countText: '1 of 20 classes',
          family: 'god-class', icon: 'eye', shape: 'class'
        }),
        expect.objectContaining({
          anchorId: 'BRAIN_METHOD', name: 'Brain Method', countText: '2 methods',
          family: 'brain-method', icon: 'brain', shape: 'method'
        })
      ]
    });
  });

  it('infers kind metadata for older JSON that lacks type and methodLevel', () => {
    const prepared = prepareReportData({
      project: { hasAnyDisharmony: true },
      classMap: { classCount: 10 },
      disharmonies: [
        finding({ type: undefined, methodLevel: undefined }),
        finding({
          title: 'Feature Envy', type: undefined, methodLevel: undefined,
          anchorId: 'FEATURE_ENVY'
        })
      ]
    });

    expect(prepared.disharmonies[0]).toEqual(expect.objectContaining({
      family: 'god-class', shape: 'class', icon: 'eye', hasShape: true, hasIcon: true
    }));
    expect(prepared.disharmonies[1]).toEqual(expect.objectContaining({
      family: 'feature-envy', shape: 'method', icon: 'magnet'
    }));
    expect(prepared.summary.kinds[1].name).toBe('Feature Envy');
  });

  it('uses generic styling for identifiers inherited from the style map prototype', () => {
    const prepared = prepareReportData({
      project: { hasAnyDisharmony: true },
      disharmonies: [finding({
        anchorId: '__proto__',
        title: 'Unknown Finding',
        type: undefined
      })]
    });

    expect(prepared.disharmonies[0]).toEqual(expect.objectContaining({
      family: 'other-smell',
      shape: 'class',
      icon: '',
      hasShape: true,
      hasIcon: false
    }));
    expect(() => renderTemplate(template, prepared)).not.toThrow();
  });

  it('uses a plain fallback name for identifiers inherited from the name map', () => {
    const prepared = prepareReportData({
      project: { hasAnyDisharmony: true },
      disharmonies: [finding({
        anchorId: '__defineGetter__',
        title: 'Unknown Finding',
        type: undefined
      })]
    });

    expect(prepared.summary.kinds[0].name).toBe('Unknown Finding');
    expect(() => renderTemplate(template, prepared)).not.toThrow();
  });

  it('groups classes named in multiple sections by path and counts repeated method findings', () => {
    const prepared = prepareReportData({
      project: { hasAnyDisharmony: true },
      classMap: { classCount: 3 },
      disharmonies: [
        finding({
          table: {
            headers: ['Class', 'Priority', 'Commit Count'],
            rows: [
              findingRow('Same.java', 'src/one/Same.java', 1, 50),
              findingRow('Same.java', 'src/two/Same.java', 2, 40)
            ]
          }
        }),
        finding({
          title: 'Brain Methods', type: 'Brain Method', anchorId: 'BRAIN_METHOD', methodLevel: true,
          table: {
            headers: ['Class', 'Priority', 'Commit Count'],
            rows: [
              findingRow('Same.java', 'src/one/Same.java', 1, 30),
              findingRow('Same.java', 'src/one/Same.java', 2, 20),
              findingRow('Same.java', 'src/two/Same.java', 3, 10)
            ]
          }
        })
      ]
    });

    expect(prepared.namedInMore.hasClasses).toBe(true);
    expect(prepared.namedInMore.countText)
      .toBe('2 classes come up under two or more kinds of problem.');
    expect(prepared.namedInMore.classes[0]).toEqual({
      name: 'src/one/Same',
      kinds: [
        expect.objectContaining({ anchorId: 'GOD', name: 'God Class', hasTimes: false }),
        expect.objectContaining({ anchorId: 'BRAIN_METHOD', name: 'Brain Method', times: 2, hasTimes: true })
      ]
    });
    expect(prepared.namedInMore.classes[1].name).toBe('src/two/Same');
  });

  it('flags priorities 1 through 3 and colors commit counts relative to the whole table', () => {
    const untrustedLastRow = findingRow('D.java', 'src/D.java', 4, 10);
    Object.assign(untrustedLastRow.cells[1], { hasFlag: true, flagLevel: '1' });
    untrustedLastRow.cells[2].countFar = true;

    const prepared = prepareReportData({
      project: { hasAnyDisharmony: true },
      classRelationshipsToRemove: {
        hasRelationships: true,
        relationships: [
          { simpleSourceClassName: 'A', simpleTargetClassName: 'B', priority: 1 },
          {
            simpleSourceClassName: 'B',
            simpleTargetClassName: 'C',
            priority: 4,
            hasFlag: true,
            flagLevel: '1'
          }
        ]
      },
      packageRelationshipsToRemove: {
        hasRelationships: true,
        relationships: [{ sourcePackage: 'a', targetPackage: 'b', priority: 2 }]
      },
      disharmonies: [finding({
        table: {
          headers: ['Class', 'Priority', 'Commit Count'],
          rows: [
            findingRow('A.java', 'src/A.java', 1, 90),
            findingRow('B.java', 'src/B.java', 2, 45),
            findingRow('C.java', 'src/C.java', 3, 30),
            untrustedLastRow
          ]
        }
      })]
    });

    expect(prepared.classRelationshipsToRemove.relationships[0])
      .toEqual(expect.objectContaining({ hasFlag: true, flagLevel: '1' }));
    expect(prepared.classRelationshipsToRemove.relationships[1].hasFlag).toBe(false);
    expect(prepared.classRelationshipsToRemove.relationships[1].flagLevel).toBeUndefined();
    expect(prepared.packageRelationshipsToRemove.relationships[0])
      .toEqual(expect.objectContaining({ hasFlag: true, flagLevel: '2' }));

    const rows = prepared.disharmonies[0].table.rows;
    expect(rows[0].cells[1]).toEqual(expect.objectContaining({ hasFlag: true, flagLevel: '1' }));
    expect(rows[0].cells[2].countFar).toBe(true);
    expect(rows[1].cells[2].countNear).toBe(true);
    expect(rows[2].cells[2].countNear).toBe(true);
    expect(rows[3].cells[1].hasFlag).toBe(false);
    expect(rows[3].cells[1].flagLevel).toBeUndefined();
    expect(rows[3].cells[2].countFar).toBeUndefined();
    expect(rows[3].cells[2].countNear).toBeUndefined();
  });

  it('adds priority flags to class-cycle summary rows without changing priority order', () => {
    const prepared = prepareReportData({
      classCycles: {
        summary: [
          { cycleName: 'Third', priority: 3 },
          { cycleName: 'First', priority: 1 },
          { cycleName: 'Other', priority: 4 },
          { cycleName: 'Second', priority: 2 }
        ]
      }
    });

    expect(prepared.classCycles.summary.map(({ cycleName, priority, hasFlag, flagLevel }) => ({
      cycleName, priority, hasFlag, flagLevel
    }))).toEqual([
      { cycleName: 'First', priority: 1, hasFlag: true, flagLevel: '1' },
      { cycleName: 'Second', priority: 2, hasFlag: true, flagLevel: '2' },
      { cycleName: 'Third', priority: 3, hasFlag: true, flagLevel: '3' },
      { cycleName: 'Other', priority: 4, hasFlag: false, flagLevel: undefined }
    ]);
  });

  it('leaves commit counts plain in tables with fewer than three rows', () => {
    const prepared = prepareReportData({
      disharmonies: [finding({
        table: {
          headers: ['Class', 'Priority', 'Commit Count'],
          rows: [
            findingRow('A.java', 'src/A.java', 1, 100),
            findingRow('B.java', 'src/B.java', 2, 99)
          ]
        }
      })]
    });

    for (const row of prepared.disharmonies[0].table.rows) {
      expect(row.cells[2].countFar).toBeUndefined();
      expect(row.cells[2].countNear).toBeUndefined();
    }
  });

  it('omits the added page parts when the report metadata disables them', () => {
    const prepared = prepareReportData({
      project: { hasAnyDisharmony: false },
      classMap: { classCount: 2 },
      disharmonies: [finding()]
    });
    expect(prepared.hasPageParts).toBe(false);
    expect(prepared.summary.classCount).toBe(2);
  });
});

describe('upstream report template content', () => {
  it('renders the index, counters, kind marks and guide with working SVG references', () => {
    const html = renderTemplate(template, prepareReportData(fixture));
    const doc = new JSDOM(html).window.document;

    expect(doc.getElementById('IN_THIS_REPORT')).not.toBeNull();
    expect(doc.getElementById('FINDINGS_SUMMARY')).not.toBeNull();
    expect(doc.querySelector('.rf-counters').textContent).toContain('335');
    expect(doc.querySelector('.rf-counters').textContent).toContain('32');
    expect(doc.querySelector('.rf-counters').textContent).toContain('packages analysed');
    expect(doc.getElementById('WHAT_THINGS_MEAN')).not.toBeNull();
    expect(doc.querySelectorAll('th[id^="LIMIT_"]')).toHaveLength(25);
    expect(doc.body.textContent).toContain('Each method counts 1');
    expect(doc.body.textContent).toContain('How many decisions a method makes');
    expect(doc.querySelector('#LIMIT_BRAIN_CLASS_BrainMethods')?.parentElement.textContent)
      .toContain('lower');

    const godHeading = doc.getElementById('GOD');
    expect(godHeading.querySelector('use[href="#rf-shape-class"]')).not.toBeNull();
    expect(godHeading.querySelector('use[href="#rf-icon-eye"]')).not.toBeNull();
    expect(doc.querySelector('symbol#rf-icon-eye')).not.toBeNull();

    for (const use of doc.querySelectorAll('use')) {
      const href = use.getAttribute('href');
      expect(href).toMatch(/^#/);
      expect(doc.querySelector(`symbol${href}`)).not.toBeNull();
    }
  });

  it('keeps graph popups above the largest-cycle DOT threshold and guards only the inline SVG', () => {
    const report = structuredClone(fixture);
    report.classCycles.largestCycle.dotThresholdExceeded = true;
    const doc = new JSDOM(renderTemplate(template, prepareReportData(report))).window.document;

    const cyclePopup = `popup-${report.classCycles.largestCycle.cycleIdentifier}`;
    expect(doc.querySelector('[data-popup="popup-classGraph"]')).not.toBeNull();
    expect(doc.querySelector(`[data-popup="${cyclePopup}"]`)).not.toBeNull();
    expect(doc.getElementById(cyclePopup)).not.toBeNull();
    expect(doc.getElementById(report.classCycles.largestCycle.cycleIdentifier)).toBeNull();
    expect(doc.querySelector('[data-rf-table="largest-cycle-breakdown"]')).not.toBeNull();
    expect(doc.body.textContent).toContain('SVG is too big to render quickly');
  });

  it('keeps all new in-report links resolved when optional sections are absent', () => {
    const report = structuredClone(fixture);
    report.classRelationshipsToRemove.hasRelationships = false;
    report.packageMap.hasEdges = false;
    report.packageRelationshipsToRemove.hasRelationships = false;
    report.hasDisharmonies = false;
    report.disharmonies = [];
    report.classCycles.hasCycles = false;
    const doc = new JSDOM(renderTemplate(template, prepareReportData(report))).window.document;

    const unresolved = [...doc.querySelectorAll('a[href^="#"]')]
      .map(link => link.getAttribute('href'))
      .filter(href => !doc.getElementById(href.slice(1)));
    expect(unresolved).toEqual([]);
  });
});
