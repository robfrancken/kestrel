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
 * What must not end up in the bundle (security reviews of #425 and #434): what the SDK brings for its HTTP transports,
 * OAuth and its client (express, hono, jose, cross-spawn, eventsource, and its own files for them), which a stdio
 * server never loads; and of egress anything but the local socket and the untrusted-data envelope, which
 * `@suite/egress/local-socket` and `@suite/egress/untrusted` keep out (the router, shares, the browse proxy and DNS).
 */
const FORBIDDEN = new RegExp(
  [
    String.raw`[\\/]node_modules[\\/](?:express|hono|@hono|jose|cross-spawn|eventsource)[\\/]`,
    String.raw`[\\/]@modelcontextprotocol[\\/]sdk[\\/]dist[\\/](?:esm|cjs)[\\/](?:client[\\/]|shared[\\/]auth|server[\\/](?:auth[\\/]|middleware[\\/]|(?:express|sse|sseKeepAlive|streamableHttp|webStandardStreamableHttp|requestBody)\.js))`,
    String.raw`[\\/]packages[\\/]egress[\\/]src[\\/](?!(?:local-socket|untrusted)\.ts$)`,
  ].join('|'),
);

/** The bundled modules that must not be there. */
export function forbiddenModules(moduleIds) {
  return moduleIds.filter((id) => FORBIDDEN.test(id));
}

/**
 * The Node modules the bundle may import: what a stdio server, zod, ajv and the local socket use. No http, tls, dgram,
 * dns or child_process (review of #434).
 */
const ALLOWED_IMPORTS = new Set([
  'buffer',
  'crypto',
  'events',
  'fs',
  'fs/promises',
  'net',
  'os',
  'path',
  // The SDK's stdio transport imports `node:process`.
  'process',
  'stream',
  'url',
  'util',
]);

/** The imports of the bundle outside ALLOWED_IMPORTS. */
export function disallowedImports(imports) {
  return imports.filter((id) => !ALLOWED_IMPORTS.has(id.replace(/^node:/, '')));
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
  const imports = disallowedImports(chunks.flatMap((chunk) => [...chunk.imports, ...chunk.dynamicImports]));
  if (imports.length > 0)
    throw new Error(`${MCP_SCRIPT} must not import these modules:\n${imports.join('\n')}`);
  return path.join(outDir, MCP_SCRIPT);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await buildMcp();
