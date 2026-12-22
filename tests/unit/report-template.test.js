// Report template layout invariants: report pages must use the available
// width (95% of the view) instead of a fixed pixel cap for chart areas.
import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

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

  it('renders Commit Count tier classes for far and near counts', () => {
    const template = loadTemplate('assets');
    expect(template).toContain('<td class="rf-text-{{align}}">{{#countFar}}<span class="rf-limit-far">{{{content}}}</span>{{/countFar}}{{^countFar}}{{#countNear}}<span class="rf-limit-near">{{{content}}}</span>{{/countNear}}{{^countNear}}{{{content}}}{{/countNear}}{{/countFar}}</td>');
    expect(template).not.toContain('<td class="rf-text-{{align}}{{#countFar}}');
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

  it('uses upstream kind colors and ring marks for cycle relationship headings', () => {
    const template = loadTemplate('assets');
    expect(template).toContain('h2 id="CLASSEDGES" class="rf-text-center rf-kind-cycle"');
    expect(template).toContain('h2 id="PACKAGEEDGES" class="rf-text-center rf-kind-cycle"');
    expect(template).toContain('h2 id="CYCLES" class="rf-text-center rf-kind-cycle"');
    expect(template.match(/rf-icon-ring/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
