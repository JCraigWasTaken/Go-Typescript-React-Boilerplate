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

interface PrecacheEntry {
  url: string;
  revision: string;
}

function walk(dir: string, prefix = ''): string[] {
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

      const manifest: PrecacheEntry[] = emitted.sort().map(f => ({
        url: `/${f}`,
        // Every entry's bytes are already in the hashed name or in the
        // index.html hash that keys BUILD_ID; revision is kept for
        // readability/debugging of the emitted worker.
        revision: createHash('sha256')
          .update(readFileSync(path.join(outDir, f)))
          .digest('hex')
          .slice(0, 8),
      }));

      const buildId = createHash('sha256')
        .update(readFileSync(path.join(outDir, 'index.html')))
        .digest('hex')
        .slice(0, 16);

      const out = readFileSync(templatePath, 'utf8')
        .replace('/*__PRECACHE_MANIFEST__*/', JSON.stringify(manifest, null, 2))
        .replace('/*__BUILD_ID__*/', buildId);

      writeFileSync(path.join(outDir, 'service-worker.js'), out);
      console.log(
        `emit-service-worker: wrote build/service-worker.js (build ${buildId}, precaching ${manifest.length} entries)`
      );
    },
  };
}
