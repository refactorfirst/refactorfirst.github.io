// Report template layout invariants: report pages must use the available
// width (95% of the view) instead of a fixed pixel cap for chart areas.
import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { prepareReportData, renderTemplate } from '../../lib/renderer.js';

const fixture = JSON.parse(
  readFileSync(
    path.join(import.meta.dir, '../fixtures/junit4-report.json'),
    'utf8'
  )
);

function loadTemplate(which) {
  return readFileSync(
    path.join(
      import.meta.dir, '../../',
      which === 'assets' ? 'assets/refactor-first-report.mustache' : 'public/assets/refactor-first-report.mustache'
    ),
    'utf8'
  );
}

describe('bundled report template', () => {
  it('chart areas use 95% width instead of a fixed pixel limit', () => {
    const template = loadTemplate('assets');
    expect(template).not.toContain('width: 1100px');
    expect(template).not.toContain('max-width: 1100px');
    expect(template).toContain('width: 95%');
  });

  it('keeps each Significant Duplication partner on one line', () => {
    const globalCss = readFileSync(
      path.join(import.meta.dir, '../../app/globals.css'),
      'utf8'
    );
    expect(globalCss).toMatch(
      /\.rf-duplicate-partner\s*\{[^}]*white-space:\s*nowrap/s
    );
  });

  it('the served public/ copy is identical to the source template', () => {
    expect(loadTemplate('public')).toBe(loadTemplate('assets'));
  });

  it('does not conditionally present the largest cycle in the template', () => {
    const template = loadTemplate('assets');
    expect(template).not.toContain('{{#classCycles.largestCycle.dotThresholdExceeded}}');
    expect(template).not.toContain('{{^classCycles.largestCycle.dotThresholdExceeded}}');
  });

  it('keeps Commit Count markup presentation-neutral in both templates', () => {
    const template = loadTemplate('assets');
    expect(template).toContain('<td class="rf-text-{{align}}">{{{content}}}</td>');
    expect(template).not.toContain('rf-limit-far');
    expect(template).not.toContain('rf-limit-near');
    expect(loadTemplate('public')).toBe(template);
  });

  it('Commit Count color classes do not set cell borders', () => {
    const globalCss = readFileSync(
      path.join(import.meta.dir, '../../app/globals.css'),
      'utf8'
    );
    expect(globalCss).toMatch(/\.rf-limit-far\s*\{[^}]*color:[^}]*\}/s);
    expect(globalCss).toMatch(/\.rf-limit-near\s*\{[^}]*color:[^}]*\}/s);
    expect(globalCss).not.toMatch(/\.rf-limit-(?:far|near)\s*\{[^}]*(?:border|outline|box-shadow)/s);
  });

  it('keeps cycle heading markup presentation-neutral in both templates', () => {
    const template = loadTemplate('assets');
    expect(template).not.toContain('rf-heading-marks');
    expect(template).not.toContain('rf-kind-cycle');
    expect(loadTemplate('public')).toBe(template);
  });

  it('renders cycle heading and Commit Count decorations from the bundled template', () => {
    const html = renderTemplate(
      loadTemplate('assets'),
      prepareReportData(fixture)
    );
    const doc = new JSDOM(html).window.document;

    for (const [id, title] of [
      ['CLASSEDGES', 'Class Relationship Removal Priority'],
      ['PACKAGEEDGES', 'Package Relationship Removal Priority'],
      ['CYCLES', 'Class Cycles']
    ]) {
      const heading = doc.getElementById(id);
      expect(heading.textContent.trim()).toBe(title);
      expect(heading.classList.contains('rf-kind-cycle')).toBe(true);
      expect(heading.querySelector('use[href="#rf-icon-ring"]')).not.toBeNull();
    }

    for (const selector of ['.rf-limit-far', '.rf-limit-near']) {
      const count = doc.querySelector(selector);
      expect(count).not.toBeNull();
      expect(count.textContent).toMatch(/^\d+$/);
      expect(count.closest('td')).not.toBeNull();
      expect(count.closest('td').classList.contains(selector.slice(1))).toBe(false);
    }
  });
});
