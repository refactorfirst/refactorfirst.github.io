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
});
