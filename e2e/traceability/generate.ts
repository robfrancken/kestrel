import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { format, resolveConfig } from 'prettier';
import ts from 'typescript';
import { parse } from 'yaml';

import { withBrand } from '../../packages/brand/src/index.ts';
import { readRequirements, type Requirement } from './extract-requirements.ts';

// The requirement traceability matrix (WP 3.2): every ID of 00 §4 and §6 and of the applet designs → the e2e specs
// tagged with it, the OSes those run on, the manual checks in e2e/manual-checks.yaml, and the perf benchmarks
// (perf/bench/perf-<n>-*.ts). `pnpm e2e:trace` writes e2e/TRACEABILITY.md; `pnpm e2e:trace:check` fails when an ID is
// uncovered or the file is stale. An applet requirement of a later phase that nothing covers yet is planned: listed,
// not required.

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const MATRIX_FILE = path.join(ROOT, 'e2e/TRACEABILITY.md');
export const MANUAL_FILE = path.join(ROOT, 'e2e/manual-checks.yaml');
const SPECS_DIR = 'e2e/specs/';
const BENCH_DIR = 'perf/bench';

export const OSES = ['macOS', 'Windows', 'Linux'] as const;
export type Os = (typeof OSES)[number];

const ID_TAG = /^[A-Z]+-\d+$/;

// --- Playwright's `--list --reporter=json` output, as much of it as is read here ---------------------------------

export interface ListSpec {
  title: string;
  tags: string[];
  file: string;
  line: number;
  tests: { annotations: { type: string; description?: string }[] }[];
}

export interface ListSuite {
  title: string;
  file: string;
  specs: ListSpec[];
  suites?: ListSuite[];
}

export interface PlaywrightList {
  config: { rootDir: string };
  suites: ListSuite[];
}

export interface SpecTest {
  /** Relative to the repository root. */
  file: string;
  line: number;
  /** Describe titles and the test title, joined with ›. */
  title: string;
  /** Requirement IDs from the test's tags. */
  ids: string[];
  /** What the test needs from the machine (`test.use({ requires })`, e2e/requires.ts). */
  requires: string[];
  /**
   * The product bug a `test.fail()` test documents (the `fail` annotation's description, else a `bug` annotation's),
   * or null.
   */
  fails: string | null;
  /** A `test.fixme()` test doesn't run, so it covers nothing. */
  fixme: boolean;
  /**
   * The OSes from an `os` annotation (`{ type: 'os', description: 'Linux' }`), for a need `requires` can't express,
   * such as the Docker environment's TLS certificates; null to derive them from `requires`.
   */
  os: Os[] | null;
}

export interface ManualCheck {
  id: string;
  title: string;
  steps: string[];
  /** The date it was last walked, YYYY-MM-DD. */
  verified: string;
  /** The app version it was walked on. */
  version: string;
  os: Os[];
}

/**
 * The `requires` in force at `line` (1-based) of a spec: every `test.use({ requires: [...] })` at the top level of
 * the file or in a `test.describe` callback enclosing that line. Read statically, so listing needs no app.
 */
export function requiresAt(source: string, line: number): string[] {
  const file = ts.createSourceFile('spec.ts', source, ts.ScriptTarget.Latest, true);
  const position = file.getPositionOfLineAndCharacter(line - 1, 0);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'use' &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'test'
    ) {
      const scope = enclosingFunction(node);
      if (!scope || (scope.getStart() <= position && position <= scope.getEnd())) {
        for (const arg of node.arguments) {
          if (!ts.isObjectLiteralExpression(arg)) continue;
          for (const property of arg.properties) {
            if (
              ts.isPropertyAssignment(property) &&
              property.name.getText() === 'requires' &&
              ts.isArrayLiteralExpression(property.initializer)
            )
              for (const element of property.initializer.elements)
                if (ts.isStringLiteral(element)) found.push(element.text);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...new Set(found)];
}

function enclosingFunction(node: ts.Node): ts.Node | null {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) return parent;
  return null;
}

/** Where a test with these requirements runs on CI (e2e/README.md): Linux has everything. */
export function oses(requires: readonly string[]): Os[] {
  return requires.some((need) => need === 'ssh' || need === 'mariadb') ? ['Linux'] : [...OSES];
}

/** The tests under e2e/specs/ from Playwright's listing, with their IDs, requirements and expected failures. */
export function specTestsFromList(list: PlaywrightList, readSource: (file: string) => string): SpecTest[] {
  const tests: SpecTest[] = [];
  const sources = new Map<string, string>();
  const source = (file: string): string => {
    let text = sources.get(file);
    if (text === undefined) {
      text = readSource(file);
      sources.set(file, text);
    }
    return text;
  };
  const walk = (suite: ListSuite, titles: string[]): void => {
    for (const spec of suite.specs) {
      if (!spec.file.startsWith(SPECS_DIR)) continue;
      const annotations = spec.tests.flatMap((test) => test.annotations);
      const fail = annotations.find((annotation) => annotation.type === 'fail');
      const os = annotations.find((annotation) => annotation.type === 'os');
      tests.push({
        file: spec.file,
        line: spec.line,
        title: [...titles, spec.title].join(' › '),
        ids: spec.tags.filter((tag) => ID_TAG.test(tag)),
        requires: requiresAt(source(spec.file), spec.line),
        fails: fail
          ? (fail.description ??
            annotations.find((annotation) => annotation.type === 'bug')?.description ??
            'expected to fail')
          : null,
        fixme: annotations.some((annotation) => annotation.type === 'fixme' || annotation.type === 'skip'),
        os: os ? OSES.filter((name) => (os.description ?? '').split(/,\s*/).includes(name)) : null,
      });
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  for (const suite of list.suites) walk(suite, []);
  return tests;
}

/** Reads e2e/manual-checks.yaml; an entry without steps, a date or a version is an error. */
export function parseManualChecks(text: string): ManualCheck[] {
  const data: unknown = parse(text) ?? [];
  if (!Array.isArray(data)) throw new Error('manual-checks.yaml must be a list.');
  return data.map((entry: Record<string, unknown>, index) => {
    const id = typeof entry['id'] === 'string' ? entry['id'] : `entry ${index + 1}`;
    const fail = (field: string): never => {
      throw new Error(`manual-checks.yaml: ${id} needs ${field}.`);
    };
    const string = (field: string): string => {
      const value = entry[field];
      if (value instanceof Date) return value.toISOString().slice(0, 10);
      return typeof value === 'string' || typeof value === 'number' ? String(value) : fail(field);
    };
    const list = (field: string): string[] => {
      const value = entry[field];
      return Array.isArray(value) && value.length > 0
        ? value.map(String)
        : fail(`${field} (a non-empty list)`);
    };
    const os = list('os');
    for (const name of os)
      if (!(OSES as readonly string[]).includes(name)) fail(`os from ${OSES.join(', ')}`);
    return {
      id: string('id'),
      title: string('title'),
      steps: list('steps'),
      verified: string('verified'),
      version: string('version'),
      os: os as Os[],
    };
  });
}

/** perf/bench/perf-<n>-*.ts → PERF-<n> (WP 3.3's benchmarks). */
export function perfBenchIds(files: readonly string[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const file of [...files].sort()) {
    const match = /^perf-(\d+)-.+\.ts$/.exec(file);
    if (match) ids.set(`PERF-${match[1]}`, `${BENCH_DIR}/${file}`);
  }
  return ids;
}

export interface MatrixRow {
  requirement: Requirement;
  tests: SpecTest[];
  manual: ManualCheck | null;
  bench: string | null;
  oses: Os[];
}

export interface Matrix {
  rows: MatrixRow[];
  /** IDs with no running spec, manual check or benchmark. */
  uncovered: string[];
  /** Later-phase IDs (`phase`) with none of them yet: listed, not required. */
  planned: string[];
  /** Tags or manual checks naming no requirement. */
  unknownIds: string[];
}

export function buildMatrix(input: {
  requirements: Requirement[];
  tests: SpecTest[];
  manual: ManualCheck[];
  perf: Map<string, string>;
}): Matrix {
  const known = new Set(input.requirements.map((requirement) => requirement.id));
  const rows = input.requirements.map((requirement): MatrixRow => {
    const tests = input.tests.filter((test) => !test.fixme && test.ids.includes(requirement.id));
    const manual = input.manual.find((check) => check.id === requirement.id) ?? null;
    const bench = input.perf.get(requirement.id) ?? null;
    const covered = new Set<Os>([
      ...tests.flatMap((test) => test.os ?? oses(test.requires)),
      ...(manual?.os ?? []),
      ...(bench ? OSES : []),
    ]);
    return { requirement, tests, manual, bench, oses: OSES.filter((os) => covered.has(os)) };
  });
  const named = [...input.tests.flatMap((test) => test.ids), ...input.manual.map((check) => check.id)];
  const bare = rows.filter((row) => row.tests.length === 0 && !row.manual && !row.bench);
  return {
    rows,
    uncovered: bare.filter((row) => row.requirement.phase === undefined).map((row) => row.requirement.id),
    planned: bare.filter((row) => row.requirement.phase !== undefined).map((row) => row.requirement.id),
    unknownIds: [...new Set(named.filter((id) => !known.has(id)))].sort(),
  };
}

const anchor = (id: string): string => `manual-${id.toLowerCase()}`;
const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

function specsCell(row: MatrixRow): string {
  const parts: string[] = [];
  const byFile = new Map<string, SpecTest[]>();
  for (const test of row.tests) byFile.set(test.file, [...(byFile.get(test.file) ?? []), test]);
  for (const [file, tests] of byFile) {
    const failing = tests.filter((test) => test.fails !== null).length;
    parts.push(
      `\`${path.posix.basename(file)}\` (${tests.length}${failing > 0 ? `, ${failing} expected to fail` : ''})`,
    );
  }
  if (row.bench) parts.push(`benchmark \`${row.bench}\``);
  if (parts.length > 0) return parts.join(', ');
  const { phase } = row.requirement;
  return phase === undefined || row.manual ? '**missing**' : `planned (Phase ${phase})`;
}

export function renderMarkdown(matrix: Matrix): string {
  const rows = matrix.rows;
  const automated = rows.filter((row) => row.tests.length > 0).length;
  const manualOnly = rows.filter((row) => row.tests.length === 0 && row.manual).length;
  const benchmarks = rows.filter((row) => row.bench).length;
  const lines = [
    '# Requirement traceability',
    '',
    '<!-- Generated by `pnpm e2e:trace` (e2e/traceability/generate.ts). Do not edit by hand. -->',
    '',
    'Every v1 requirement of 00-product §4, every performance budget of §6 and every requirement of the applet designs',
    '(`sites`, `review`, `deploy`, `monitor`), with the end-to-end specs tagged with its ID (`e2e/specs/`), the OSes those',
    'run on in CI, the performance benchmark (`perf/bench/`), and the manual check (`e2e/manual-checks.yaml`) where',
    'automation is impractical. An applet requirement of a later phase that nothing covers yet is planned.',
    '`pnpm e2e:trace:check` fails when any other ID has no coverage or this file is out of date.',
    '',
    `**${rows.length} requirements:** ${automated} with automated specs, ${benchmarks} with performance benchmarks,` +
      ` ${manualOnly} with only a manual check, ${matrix.uncovered.length} missing,` +
      ` ${matrix.planned.length} planned for a later phase.`,
    '',
    '| ID | Requirement | Specs | OSes | Manual check |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    const { id, title } = row.requirement;
    const manual = row.manual ? `[${id}: ${cell(row.manual.title)}](#${anchor(id)})` : '';
    // The specs write `{brand}` and `{applet.<id>}`; this file is reader-facing, so it names them (scripts/brand.mjs).
    lines.push(
      `| ${id} | ${cell(withBrand(title))} | ${specsCell(row)} | ${row.oses.join(', ')} | ${manual} |`,
    );
  }

  const failing = rows.flatMap((row) => row.tests.filter((test) => test.fails !== null));
  const unique = [...new Map(failing.map((test) => [`${test.file}:${test.line}`, test])).values()];
  if (unique.length > 0) {
    lines.push('', '## Expected failures', '');
    lines.push(
      'Specs marked `test.fail()` because they found a product bug; they pass once it is fixed.',
      '',
    );
    for (const test of unique)
      lines.push(`- \`${test.file}\` ${test.title} (${test.ids.join(', ')}): ${test.fails ?? ''}`);
  }

  const manual = rows.flatMap((row) => (row.manual ? [row.manual] : []));
  if (manual.length > 0) {
    lines.push('', '## Manual checks');
    for (const check of manual) {
      lines.push('', `<a id="${anchor(check.id)}"></a>`, '', `### ${check.id}: ${check.title}`, '');
      lines.push(...check.steps.map((step, index) => `${index + 1}. ${step}`));
      lines.push('', `Last verified ${check.verified} on ${check.version} (${check.os.join(', ')}).`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Formats the matrix as Prettier would, so `pnpm format:check` accepts the generated file. */
export async function formatMarkdown(markdown: string): Promise<string> {
  const options = (await resolveConfig(MATRIX_FILE)) ?? {};
  return format(markdown, { ...options, parser: 'markdown' });
}

/** Lists the e2e project's tests without running them. */
export function listSpecs(): PlaywrightList {
  const output = execFileSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['exec', 'playwright', 'test', '--list', '--reporter=json', '--project=e2e', SPECS_DIR],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' },
  );
  return JSON.parse(output) as PlaywrightList;
}

/** Collects everything from the working tree and builds the matrix. */
export function collect(): Matrix {
  const list = listSpecs();
  return buildMatrix({
    requirements: readRequirements(),
    tests: specTestsFromList(list, (file) => readFileSync(path.join(ROOT, file), 'utf8')),
    manual: existsSync(MANUAL_FILE) ? parseManualChecks(readFileSync(MANUAL_FILE, 'utf8')) : [],
    perf: perfBenchIds(readdirSync(path.join(ROOT, BENCH_DIR))),
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const matrix = collect();
  writeFileSync(MATRIX_FILE, await formatMarkdown(renderMarkdown(matrix)));
  console.log(
    `Wrote ${path.relative(process.cwd(), MATRIX_FILE)}: ${matrix.rows.length} requirements, ${matrix.uncovered.length} missing.`,
  );
}
