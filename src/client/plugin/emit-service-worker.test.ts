import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  emitServiceWorker,
  precacheUrls,
  renderServiceWorker,
  walk,
} from './emit-service-worker';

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

  it("activate deletes only this worker's app-shell caches (re-review note 2)", async () => {
    // Run the REAL rendered worker against stub Service-Worker globals and
    // fire 'activate'. An unscoped `key !== CACHE_NAME` sweep (the reviewed
    // bug) would also delete 'images-v1'; the fix must leave it alone.
    const out = renderServiceWorker(template, precacheUrls(EMITTED), 'current');
    const handlers: Record<string, (event: unknown) => void> = {};
    const deleted: string[] = [];
    const stubSelf = {
      addEventListener: (type: string, handler: (event: unknown) => void) => {
        handlers[type] = handler;
      },
      location: { origin: 'http://localhost:8080' },
      skipWaiting: () => undefined,
    };
    const stubCaches = {
      keys: async () => ['app-shell-old', 'app-shell-current', 'images-v1'],
      open: async () => ({ addAll: async () => undefined }),
      delete: async (key: string) => {
        deleted.push(key);
      },
    };
    const stubClients = { claim: () => undefined };
    let claimed = false;
    // The template has no imports; feed it its globals as parameters.
    new Function('self', 'caches', 'clients', 'fetch', out)(
      stubSelf,
      stubCaches,
      { ...stubClients, claim: () => (claimed = true) },
      () => undefined
    );
    let settled: Promise<unknown> | undefined;
    handlers.activate({ waitUntil: (p: Promise<unknown>) => (settled = p) });
    await settled;
    expect(deleted).toEqual(['app-shell-old']);
    expect(deleted).not.toContain('images-v1');
    expect(deleted).not.toContain('app-shell-current');
    expect(claimed).toBe(true);
  });
});

describe('walk', () => {
  it('lists every file under dir with /-separated relative paths', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'esw-walk-'));
    try {
      mkdirSync(path.join(dir, 'static/js'), { recursive: true });
      writeFileSync(path.join(dir, 'index.html'), '<html></html>');
      writeFileSync(path.join(dir, 'static/js/main.ab12cd34.js'), 'x');
      expect(walk(dir).sort()).toEqual([
        'index.html',
        'static/js/main.ab12cd34.js',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('emitServiceWorker (build integration)', () => {
  // Drives the real closeBundle hook over a temp build output holding the
  // REAL template, so the shipped path - walk, guard, render, write,
  // node --check - is inside the coverage gate (re-review note 1).
  function makeRoot(files: Record<string, string>) {
    const root = mkdtempSync(path.join(tmpdir(), 'esw-build-'));
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    return root;
  }

  function runCloseBundle(root: string) {
    const plugin = emitServiceWorker();
    const resolved = { root, build: { outDir: 'build' } };
    (plugin.configResolved as (c: unknown) => void)(resolved);
    (plugin.closeBundle as () => void)();
  }

  it('writes a parseable build/service-worker.js from the real template', () => {
    const root = makeRoot({
      'src/service-worker.js': template,
      'build/index.html': '<html><body>shell</body></html>',
      'build/static/js/main.ab12cd34.js': 'console.log(1);',
      'build/static/css/main.ef56gh78.css': 'body{}',
      'build/logo.svg': '<svg/>', // public/ file: copied but NOT precached
    });
    try {
      runCloseBundle(root);
      const out = readFileSync(
        path.join(root, 'build/service-worker.js'),
        'utf8'
      );
      expect(out).toContain('"/"');
      expect(out).toContain('"/static/js/main.ab12cd34.js"');
      expect(out).not.toContain('logo.svg');
      expect(out).not.toContain('__PRECACHE_MANIFEST__');
      // closeBundle itself throws if node --check fails, so reaching here
      // with the file on disk is the parse proof.
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails the build when the output has no index.html', () => {
    const root = makeRoot({
      'src/service-worker.js': template,
      'build/static/js/main.ab12cd34.js': 'x',
    });
    try {
      expect(() => runCloseBundle(root)).toThrow(/expected index.html/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('names the empty output as (nothing) in the failure message', () => {
    const root = makeRoot({ 'src/service-worker.js': template });
    mkdirSync(path.join(root, 'build'));
    try {
      expect(() => runCloseBundle(root)).toThrow(/found: \(nothing\)/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when index.html is there but no hashed assets', () => {
    // emitted.length < 2 branch: an index-only build is not offline-safe.
    const root = makeRoot({
      'src/service-worker.js': template,
      'build/index.html': '<html></html>',
    });
    try {
      expect(() => runCloseBundle(root)).toThrow(/expected index.html/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails the build when the emitted worker would not parse', () => {
    const root = makeRoot({
      // Template whose rendered output is a syntax error once both tokens
      // are swapped (the finding-1 class of bug, end to end).
      'src/service-worker.js':
        "const X = /*__PRECACHE_MANIFEST__*/ [] []; '/*__BUILD_ID__*/';",
      'build/index.html': '<html></html>',
      'build/static/js/main.ab12cd34.js': 'x',
    });
    try {
      expect(() => runCloseBundle(root)).toThrow(/syntax error/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
