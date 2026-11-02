import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// The AI never runs anything (WP 5.16 plan §3.4, AI-5): no file under core/src/ai imports the query runner, sessions,
// planOn, a driver, or any other part of the core that reaches a database. Each import into the core is checked
// against what the AI may use: its own files, the store's types, the core's egress helpers and utilities, and a few
// runtime modules that read state but run nothing (review of #468: state.ts reaches the schema service and the gate
// through runtime/internals).

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');
const AI = path.join(SRC, 'ai');

/** Core modules (relative to src, without the extension) the AI may import, and which of its files may. */
const ALLOWED: readonly { module: RegExp; files?: readonly string[] }[] = [
  { module: /^ai\// },
  { module: /^util\// },
  { module: /^egress(\/|$)/ },
  { module: /^store\/types$/ },
  { module: /^services$/ },
  { module: /^runtime\/lifecycle$/ },
  { module: /^runtime\/protection$/ },
  // The values an error may echo, read to scrub them: it opens nothing.
  { module: /^runtime\/connection-secrets$/, files: ['ai/state.ts'] },
  // The schema service (catalog reads, never the request's SQL) and the egress gate.
  { module: /^runtime\/internals$/, files: ['ai/state.ts'] },
];

/** Packages the AI may import. */
const PACKAGES = new Set([
  '@suite/contracts',
  '@suite/egress',
  '@suite/egress/untrusted',
  '@suite/sql-tools',
  '@suite/brand',
]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(path.join(dir, entry.name))
      : entry.name.endsWith('.ts')
        ? [path.join(dir, entry.name)]
        : [],
  );
}

/** Every module `file` imports, as written. */
const importsOf = (file: string): string[] =>
  [
    ...readFileSync(file, 'utf8').matchAll(
      /(?:^|\n)\s*(?:import|export)[^'"]*?from\s+'([^']+)'|import\('([^']+)'\)/g,
    ),
  ].map((match) => match[1] ?? match[2]!);

/** A core import as a module path relative to src, or null for a package or a Node module. */
function coreModule(file: string, specifier: string): string | null {
  if (specifier.startsWith('#core/')) return specifier.slice('#core/'.length);
  if (specifier.startsWith('.'))
    return path
      .relative(SRC, path.resolve(path.dirname(file), specifier))
      .split(path.sep)
      .join('/');
  return null;
}

describe('what the AI imports', () => {
  it('nothing that runs SQL, opens a session or loads a driver', () => {
    const problems: string[] = [];
    for (const file of files(AI)) {
      const own = path.relative(SRC, file).split(path.sep).join('/');
      for (const specifier of importsOf(file)) {
        const module = coreModule(file, specifier);
        if (module === null) {
          if (!specifier.startsWith('node:') && !PACKAGES.has(specifier))
            problems.push(`${own} imports ${specifier}`);
          continue;
        }
        const rule = ALLOWED.find((allowed) => allowed.module.test(module));
        if (!rule || (rule.files && !rule.files.includes(own))) problems.push(`${own} imports ${module}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the check sees a forbidden import', () => {
    const module = coreModule(path.join(AI, 'runs.ts'), '../runtime/query/runner');
    expect(module).toBe('runtime/query/runner');
    expect(ALLOWED.some((allowed) => allowed.module.test(module!))).toBe(false);
    expect(PACKAGES.has('@suite/driver-postgres')).toBe(false);
  });
});
