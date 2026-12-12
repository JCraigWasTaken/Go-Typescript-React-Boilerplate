import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

// Owns the service-worker build (issue #31, option 3). Replaces
// vite-plugin-pwa + workbox-build, which cannot be fixed in place:
// workbox-build 7.4.1 (latest) still pulls glob ^11 -> minimatch 10, both
// flagged (GHSA-3g3m-2fjr-6pw4, GHSA-c6wh-w8c3-cv3g, GHSA-g3hv-75wg-m249,
// GHSA-c859-jr93-m5j4). The plugin does exactly the one job the plugin did
// here: after the bundle is written it walks build/, collects the emitted
// app assets, injects that precache list plus a build id into the
// src/service-worker.js template, and writes build/service-worker.js.
//
// Why a build id: Vite asset filenames are already content-hashed, but
// index.html is not, so the cache name is keyed on a hash of index.html's
// bytes. The worker deletes every other cache on activate, which is the
// guard against returning users being stuck on a stale shell.
//
// PR #45 review fixes:
// - The plugin now replaces the WHOLE placeholder token
//   `/*__PRECACHE_MANIFEST__*/ []`: swapping only the comment left the empty
//   array behind, so the emitted worker ended with `] [];` and was a
//   SyntaxError (finding 1). The build ends with `node --check` on the
//   emitted file (finding 3), and emit-service-worker.test.ts renders the
//   REAL template and parses it.
// - index.html is precached as `/`, not `/index.html`: the Go server answers
//   `/index.html` with a 301 to `./`, and Chromium refuses to satisfy a
//   navigation from a redirected cached response (finding 2). Workbox hid
//   this by re-wrapping redirected precache responses.
// - `revision` values were computed and ignored by the worker; dropped
//   (finding 4). Content-hashed filenames plus the index.html-keyed build id
//   already pin every byte.

export function walk(dir: string, prefix = ''): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) {
      found.push(...walk(abs, rel));
    } else {
      found.push(rel);
    }
  }
  return found;
}

// Precache URLs from the emitted files. index.html is served at `/` (see
// the header: precaching `/index.html` would cache a 301), the rest keep
// their built path.
export function precacheUrls(emitted: string[]): string[] {
  return emitted.sort().map(f => (f === 'index.html' ? '/' : `/${f}`));
}

// The exact placeholder tokens in src/service-worker.js. They include the
// surrounding literal (the empty array, the quotes) so the swap is total:
// the template is valid JS/TS on disk (tsc checks it - it lives under
// src/), and nothing is left behind in the emitted file. Swapping only the
// comment and leaving `[]` produced `] [];` - the finding-1 SyntaxError.
export const MANIFEST_TOKEN = '/*__PRECACHE_MANIFEST__*/ []';
export const BUILD_ID_TOKEN = "'/*__BUILD_ID__*/'";

// Inject the manifest and build id into the template.
export function renderServiceWorker(
  template: string,
  urls: string[],
  buildId: string
): string {
  if (
    !template.includes(MANIFEST_TOKEN) ||
    !template.includes(BUILD_ID_TOKEN)
  ) {
    throw new Error(
      'emit-service-worker: template is missing a placeholder token'
    );
  }
  // Each token must appear exactly once: replace() swaps only the first
  // occurrence, so a token repeated in prose (as a comment once was) would
  // leave the real placeholder unreplaced.
  const occurrences = (token: string) => template.split(token).length - 1;
  if (occurrences(MANIFEST_TOKEN) !== 1 || occurrences(BUILD_ID_TOKEN) !== 1) {
    throw new Error(
      'emit-service-worker: a placeholder token appears more than once in the template'
    );
  }
  return template
    .replace(MANIFEST_TOKEN, JSON.stringify(urls, null, 2))
    .replace(BUILD_ID_TOKEN, `'${buildId}'`);
}

export function emitServiceWorker(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'emit-service-worker',
    apply: 'build',
    // 'post' so our closeBundle runs after Vite has written the bundle.
    enforce: 'post',
    configResolved(resolved) {
      config = resolved;
    },
    closeBundle() {
      const root = config.root;
      const outDir = path.resolve(root, config.build.outDir);
      const templatePath = path.resolve(root, 'src/service-worker.js');

      // The emitted app: index.html plus everything under the assetsDir
      // ('static', see vite.config.mts - the Go server's one-year
      // Cache-Control rule keys on "/static"). public/ files (logos,
      // manifest.json, robots.txt) are copied to the outDir root; they are
      // not precached, matching the 4-entry manifest workbox generated.
      const emitted = walk(outDir).filter(
        f => f === 'index.html' || f.startsWith('static/')
      );

      // Guard the failure mode that bit the workbox path (workbox#3594:
      // an override left the precache manifest empty). An empty or
      // shell-less manifest here means the build is broken, not offline-safe.
      if (!emitted.includes('index.html') || emitted.length < 2) {
        throw new Error(
          `emit-service-worker: expected index.html plus hashed assets in ${outDir}, found: ${
            emitted.join(', ') || '(nothing)'
          }`
        );
      }

      const urls = precacheUrls(emitted);

      const buildId = createHash('sha256')
        .update(readFileSync(path.join(outDir, 'index.html')))
        .digest('hex')
        .slice(0, 16);

      const out = renderServiceWorker(
        readFileSync(templatePath, 'utf8'),
        urls,
        buildId
      );

      const outFile = path.join(outDir, 'service-worker.js');
      writeFileSync(outFile, out);

      // A 200 on the served script proves nothing about it (PR #45 finding
      // 5); parse it with the same check the review ran, so an emitted
      // worker that the browser would reject fails the build instead.
      try {
        execFileSync(process.execPath, ['--check', outFile], {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      } catch (err) {
        const stderr = (err as { stderr?: Buffer }).stderr?.toString() ?? '';
        throw new Error(
          `emit-service-worker: emitted worker is a syntax error:\n${stderr}`,
          { cause: err }
        );
      }

      console.log(
        `emit-service-worker: wrote build/service-worker.js (build ${buildId}, precaching ${urls.length} entries, node --check passed)`
      );
    },
  };
}
