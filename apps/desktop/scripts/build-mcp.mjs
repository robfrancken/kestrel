// WP 5.18 plan §3.6 (MCP-7): `suite-mcp` in one file, out/mcp/<exe>-mcp.js, which electron-builder ships as
// <resources>/mcp/ and an agent's client runs with the app's own binary as Node (src/main/mcp-launcher.ts). The SDK,
// zod and ajv go inside; Node's built-ins stay outside. Runs after `electron-vite build` in the build and package
// scripts, so a development checkout has it too.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const brand = JSON.parse(
  readFileSync(new URL('../../../packages/brand/brand.json', import.meta.url), 'utf8'),
);

/** `@suite/mcp-server`'s process entry. */
const ENTRY = path.resolve(here, '../../../packages/mcp-server/src/bin.ts');
export const MCP_SCRIPT = `${brand.executableName}-mcp.js`;

/**
 * What the SDK brings for its HTTP transports and OAuth, which a stdio server never loads: none of it may end up in
 * the bundle (security review of #425).
 */
const FORBIDDEN = /[\\/]node_modules[\\/](?:express|hono|@hono|jose)[\\/]/;

/** The bundled modules that must not be there. */
export function forbiddenModules(moduleIds) {
  return moduleIds.filter((id) => FORBIDDEN.test(id));
}

/** Builds the bundle into `outDir` and returns its path; throws when a forbidden module got in. */
export async function buildMcp({ outDir = path.resolve(here, '../out/mcp') } = {}) {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    mode: 'production',
    ssr: { noExternal: true },
    build: {
      ssr: ENTRY,
      outDir,
      emptyOutDir: true,
      target: 'node22',
      minify: false,
      reportCompressedSize: false,
      rollupOptions: {
        output: { format: 'cjs', entryFileNames: MCP_SCRIPT, inlineDynamicImports: true },
        // zod places a few `@__PURE__` comments where Rollup can't use them; it drops them, which changes nothing.
        onwarn(warning, warn) {
          if (warning.code !== 'INVALID_ANNOTATION') warn(warning);
        },
      },
    },
  });
  const chunks = (Array.isArray(result) ? result : [result])
    .flatMap((output) => output.output)
    .filter((item) => item.type === 'chunk');
  const forbidden = forbiddenModules(chunks.flatMap((chunk) => chunk.moduleIds));
  if (forbidden.length > 0)
    throw new Error(`${MCP_SCRIPT} must not bundle these modules:\n${forbidden.join('\n')}`);
  return path.join(outDir, MCP_SCRIPT);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await buildMcp();
