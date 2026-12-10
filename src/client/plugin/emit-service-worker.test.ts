import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { precacheUrls, renderServiceWorker } from './emit-service-worker';

// Regression tests for the PR #45 review findings. They load the REAL
// template (src/service-worker.js), so a template or renderer change that
// produces an unparseable worker - the `] [];` SyntaxError from finding 1 -
// fails here before CI or a browser ever has to find it.

const here = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.resolve(here, '../src/service-worker.js');
const template = readFileSync(templatePath, 'utf8');

const EMITTED = [
  'index.html',
  'static/js/main.ab12cd34.js',
  'static/css/main.ef56gh78.css',
];

describe('precacheUrls', () => {
  it('precaches index.html at `/`, not /index.html (finding 2)', () => {
    const urls = precacheUrls(EMITTED);
    expect(urls).toContain('/');
    expect(urls).not.toContain('/index.html');
  });

  it('keeps built asset paths under `/`', () => {
    expect(precacheUrls(EMITTED)).toEqual([
      '/',
      '/static/css/main.ef56gh78.css',
      '/static/js/main.ab12cd34.js',
    ]);
  });
});

describe('renderServiceWorker', () => {
  it('emits a worker that parses (finding 1/3)', () => {
    const out = renderServiceWorker(template, precacheUrls(EMITTED), 'abc123');
    // Parse-only check, same class of check as `node --check`: the function
    // body is never run, a syntax error throws.
    expect(() => new Function(out)).not.toThrow();
    // The old bug in one line: JSON swapped into `= /*X__*/ []` leaves a
    // second array literal and the script stops parsing.
    expect(out).not.toMatch(/\]\s*\[\s*\];/);
  });

  it('substitutes both placeholders completely', () => {
    const out = renderServiceWorker(template, precacheUrls(EMITTED), 'abc123');
    expect(out).not.toContain('__PRECACHE_MANIFEST__');
    expect(out).not.toContain('__BUILD_ID__');
    expect(out).toContain("const BUILD_ID = 'abc123';");
    expect(out).toContain('"/static/js/main.ab12cd34.js"');
  });

  it('refuses a template without the placeholders', () => {
    expect(() => renderServiceWorker('const X = 1;', ['/'], 'id')).toThrow(
      /missing a placeholder/
    );
  });

  it('refuses a template with a duplicated placeholder token', () => {
    // replace() only swaps the first occurrence; a token written in prose
    // (as a template comment once was) would leave the real one unreplaced.
    const dup = `${template}
// note: the other /*__PRECACHE_MANIFEST__*/ [] lives above`;
    expect(() => renderServiceWorker(dup, ['/'], 'id')).toThrow(
      /more than once/
    );
  });
});
