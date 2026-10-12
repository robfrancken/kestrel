import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

// PERF-2 profiling (#62): which modules end up in which renderer chunk, and which chunks the start-up path loads
// eagerly. Builds the renderer once more with the app's own electron-vite config into a temporary folder and
// reports the rendered size of every module, grouped by chunk and by package. Read-only for the app.
//
//   node perf/memory/bundle-report.ts [out.json]

const desktopDir = path.resolve(import.meta.dirname, '../../apps/desktop');
const require = createRequire(path.join(desktopDir, 'package.json'));
const { loadConfigFromFile } = (await import(
  require.resolve('electron-vite')
)) as typeof import('electron-vite');
const { build } = (await import(require.resolve('vite'))) as typeof import('vite');

/** The parts of Rollup's output chunks (and assets, `type: 'asset'`) the report reads. */
type OutputItem =
  | { type: 'asset' }
  | {
      type: 'chunk';
      fileName: string;
      isEntry: boolean;
      isDynamicEntry: boolean;
      imports: string[];
      dynamicImports: string[];
      code: string;
      modules: Record<string, { renderedLength: number }>;
    };

/** The part of Rollup's plugin context the "why" report reads. */
interface PluginContextLike {
  getModuleIds(): IterableIterator<string>;
  getModuleInfo(id: string): { importers: readonly string[]; isEntry: boolean } | null;
}

// BUNDLE_WHY=zod,sql-formatter: for each package, the static import chain from an entry to it (who pulls it in).
const why = (process.env['BUNDLE_WHY'] ?? '').split(',').filter(Boolean);
const whyChains: string[] = [];
const short = (id: string): string =>
  id.replace(/^.*node_modules\//, '').replace(/^.*\/(packages|apps)\//, '');

function importChains(context: PluginContextLike, name: string): string[] {
  const target = [...context.getModuleIds()].find((id) => id.includes(`node_modules/${name}/`));
  if (!target) return [`${name}: not in the bundle`];
  // Breadth-first from the package back to an entry, through static importers only.
  const previous = new Map<string, string | null>([[target, null]]);
  const queue = [target];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const info = context.getModuleInfo(id);
    if (info?.isEntry) {
      const chain: string[] = [];
      for (let at: string | null = id; at; at = previous.get(at) ?? null) chain.push(short(at));
      return [`${name}: ${chain.join('\n    → ')}`];
    }
    for (const importer of info?.importers ?? [])
      if (!previous.has(importer)) {
        previous.set(importer, id);
        queue.push(importer);
      }
  }
  return [`${name}: no static chain from an entry (dynamic only)`];
}

interface ChunkInfo {
  file: string;
  isEntry: boolean;
  isDynamicEntry: boolean;
  imports: string[];
  dynamicImports: string[];
  bytes: number;
  modules: { id: string; bytes: number }[];
}

const loaded = await loadConfigFromFile(
  { command: 'build', mode: 'production' },
  path.join(desktopDir, 'electron.vite.config.ts'),
);
const renderer = (loaded.config as { renderer: Record<string, unknown> }).renderer;
const outDir = mkdtempSync(path.join(tmpdir(), 'perf2-bundle-'));
const chunks: ChunkInfo[] = [];

try {
  await build({
    ...renderer,
    configFile: false,
    logLevel: 'warn',
    base: './',
    // electron-vite leaves the renderer unminified unless the config says otherwise; plain Vite would minify.
    build: {
      minify: false,
      ...(renderer['build'] as object),
      outDir,
      emptyOutDir: true,
      reportCompressedSize: false,
    },
    plugins: [
      ...((renderer['plugins'] as unknown[]) ?? []),
      {
        name: 'perf2-bundle-report',
        generateBundle(this: PluginContextLike, _options: unknown, bundle: Record<string, OutputItem>) {
          for (const name of why) whyChains.push(...importChains(this, name));
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== 'chunk') continue;
            chunks.push({
              file: chunk.fileName,
              isEntry: chunk.isEntry,
              isDynamicEntry: chunk.isDynamicEntry,
              imports: chunk.imports,
              dynamicImports: chunk.dynamicImports,
              bytes: chunk.code.length,
              modules: Object.entries(chunk.modules)
                .map(([id, info]) => ({ id, bytes: info.renderedLength }))
                .sort((a, b) => b.bytes - a.bytes),
            });
          }
        },
      },
    ],
  } as never);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

/** A module's package (node_modules name or workspace package), for grouping. */
function packageOf(id: string): string {
  const clean = id.replace(/^\0/, '').split('?')[0]!;
  const nm = clean.lastIndexOf('node_modules/');
  if (nm >= 0) {
    const rest = clean.slice(nm + 'node_modules/'.length).split('/');
    return rest[0]!.startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0]!;
  }
  const ws = clean.match(
    /\/(packages|apps)\/([^/]+)\/src\/(applets\/[^/]+\/features\/[^/]+|features\/[^/]+|[^/]+)/,
  );
  if (ws) return `@suite/${ws[2]}${ws[2] === 'app' ? `:${ws[3]}` : ''}`;
  return clean;
}

// The chunks the entry pulls in statically: what loads before any dynamic import runs.
const byFile = new Map(chunks.map((chunk) => [chunk.file, chunk]));
const staticSet = new Set<string>();
const visit = (file: string): void => {
  if (staticSet.has(file)) return;
  staticSet.add(file);
  for (const next of byFile.get(file)?.imports ?? []) visit(next);
};
for (const chunk of chunks) if (chunk.isEntry) visit(chunk.file);

const report = chunks
  .sort((a, b) => b.bytes - a.bytes)
  .map((chunk) => {
    const packages = new Map<string, number>();
    for (const module of chunk.modules)
      packages.set(packageOf(module.id), (packages.get(packageOf(module.id)) ?? 0) + module.bytes);
    return {
      file: chunk.file,
      kb: Math.round(chunk.bytes / 1024),
      static: staticSet.has(chunk.file),
      isEntry: chunk.isEntry,
      isDynamicEntry: chunk.isDynamicEntry,
      importedBy: chunks.filter((other) => other.imports.includes(chunk.file)).length,
      dynamicallyImportedBy: chunks.filter((other) => other.dynamicImports.includes(chunk.file)).length,
      packages: [...packages.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, bytes]) => ({ name, kb: Math.round(bytes / 1024) })),
    };
  });

for (const chain of whyChains) console.log(`\n${chain}`);
const out = process.argv[2];
if (out) writeFileSync(out, JSON.stringify({ chunks: report }, null, 2));
const kb = (n: number): string => `${n} KB`.padStart(8);
console.log(`Chunks loaded statically by the entry: ${[...staticSet].join(', ')}`);
for (const chunk of report.slice(0, 12)) {
  console.log(
    `\n${kb(chunk.kb)}  ${chunk.file}${chunk.static ? '  [static]' : ''}${chunk.isDynamicEntry ? '  [dynamic entry]' : ''}  imported by ${chunk.importedBy}, dynamically by ${chunk.dynamicallyImportedBy}`,
  );
  for (const pkg of chunk.packages.slice(0, 12)) console.log(`        ${kb(pkg.kb)}  ${pkg.name}`);
}
