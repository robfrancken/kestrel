import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

import { asciiSource } from './build/ascii-source.mjs';
import { CSP_PLACEHOLDER, rendererCsp } from './src/shared/csp';

/**
 * Runtime dependencies the core needs only once a session uses their driver or an SSH tunnel (PERF-2, #62): instead
 * of a top-level require(), the bundle gets stand-ins from src/shared/lazy-module.ts that require the module on first
 * use. A SQLite-only session never loads them (about 9 MB of private memory, 20 MB of working set).
 */
const LAZY_DEPENDENCIES = [
  'pg',
  'pg-cursor',
  'mysql2',
  'ssh2',
  '@libsql/hrana-client',
  '@duckdb/node-api',
  'tedious',
  'sax',
  '@clickhouse/client-web',
];

function lazyDependencies(): Plugin {
  const prefix = '\0lazy-dependency:';
  const helper = resolve(__dirname, 'src/shared/lazy-module.ts');
  const requireFromApp = createRequire(resolve(__dirname, 'package.json'));
  return {
    name: 'suite:lazy-dependencies',
    enforce: 'pre',
    resolveId: (id) => (LAZY_DEPENDENCIES.includes(id) ? `${prefix}${id}` : null),
    load(id) {
      if (!id.startsWith(prefix)) return null;
      const name = id.slice(prefix.length);
      // Named exports, read from the module at build time; each is a stand-in too (`import { Client } from 'ssh2'`).
      const names = Object.keys(requireFromApp(name) as object).filter(
        (key) => key !== 'default' && /^[A-Za-z_$][\w$]*$/.test(key),
      );
      return [
        `import { lazyExport, lazyModule } from ${JSON.stringify(helper)};`,
        `const load = () => require(${JSON.stringify(name)});`,
        'export default /* @__PURE__ */ lazyModule(load);',
        ...names.map(
          (key) => `export const ${key} = /* @__PURE__ */ lazyExport(load, ${JSON.stringify(key)});`,
        ),
      ].join('\n');
    },
  };
}

/** The main, core and SQLite worker bundles, ASCII-only: V8 then keeps their source one-byte (build/ascii-source.mjs). */
function asciiOutput(): Plugin {
  return {
    name: 'suite:ascii-output',
    // After every renderChunk hook: Vite's own esbuild pass would write the escapes back as UTF-8.
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle))
        if (output.type === 'chunk') output.code = asciiSource(output.code);
    },
  };
}

/** Writes the renderer's CSP into index.html: the dev server's WebSocket is allowed only when serving (§3.3). */
function rendererCspPlugin(): Plugin {
  let dev = false;
  return {
    name: 'suite:renderer-csp',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    transformIndexHtml: (html) => html.replace(CSP_PLACEHOLDER, rendererCsp({ dev })),
  };
}

// Workspace packages are devDependencies, so electron-vite bundles them.
// Runtime `dependencies` (native or large modules) stay external and ship in node_modules.
export default defineConfig({
  main: {
    plugins: [lazyDependencies(), asciiOutput()],
    build: {
      // The lazy ones are left to the plugin above, which requires them at run time itself.
      externalizeDeps: { exclude: LAZY_DEPENDENCIES },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          core: resolve(__dirname, 'src/core-entry.ts'),
          // One worker thread per SQLite session (WP 1.3); @suite/driver-sqlite finds it next to the core bundle.
          'sqlite-worker': resolve(__dirname, '../../packages/driver-sqlite/src/worker/worker.ts'),
          // The sites `*.localhost` router's worker thread (sites design §7.2); @suite/egress finds it the same way.
          'router-worker': resolve(__dirname, '../../packages/egress/src/router/worker.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // The review window's overlay page (review Phase 3 plan §3.2.2): it only receives `set` and `offset`.
          overlay: resolve(__dirname, 'src/overlay/preload.ts'),
        },
      },
    },
  },
  // The renderer is the Vue app shell from @suite/app (WP 1.8): Vue SFCs and the ui-kit's Tailwind styles.
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [vue(), tailwindcss(), rendererCspPlugin()],
    build: {
      // electron-vite leaves the renderer unminified; minified, the start-up chunks are half the size, and so is
      // what the renderer keeps of them in memory (the source and the web cache's copy; PERF-2, #62).
      minify: 'esbuild',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
  },
});
