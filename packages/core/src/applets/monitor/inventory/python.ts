import { z } from 'zod';

import { splitLines, withoutHashComment } from '#core/util/lines';
import { tomlPackages, tomlString } from './toml';
import { INVENTORY_PACKAGES_MAX, type FoundPackage } from './types';

// Monitor applet design §4.6 steps 1 and 2 (WP 16.10): Python's lockfiles, ecosystem `PyPI`: poetry.lock,
// Pipfile.lock and pinned requirements files (`name==version` only: a range says nothing about what is installed).
// Names are normalized as PyPI compares them (PEP 503). A package is public only when it came from PyPI: one from
// another index, a git checkout, a folder or a URL is private, and a requirements file that names another index makes
// all of its packages private.

const PYPI = /^https?:\/\/(?:pypi\.org|pypi\.python\.org|files\.pythonhosted\.org)(?:\/|$)/;
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,212}[A-Za-z0-9])?$/;

/** PEP 503: lower case, each run of `-`, `_` and `.` one `-`. */
export const pypiName = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-');

const pypi = (name: string, version: string, dev: boolean, privateSource: boolean): FoundPackage => ({
  ecosystem: 'PyPI',
  name: pypiName(name),
  version,
  dev,
  privateSource,
});

/** poetry.lock's packages: `category = "dev"` (Poetry 1) or no `main` group (Poetry 2) is dev. */
export function parsePoetryLock(text: string): FoundPackage[] | null {
  const tables = tomlPackages(text, INVENTORY_PACKAGES_MAX);
  if (tables.length === 0 && !/^\[metadata\]/m.test(text)) return null;
  return tables.flatMap(({ fields, tables: sub }) => {
    const name = tomlString(fields['name']);
    const version = tomlString(fields['version']);
    if (name === null || version === null) return [];
    const groups = fields['groups'];
    const dev = fields['category'] === 'dev' || (Array.isArray(groups) && !groups.includes('main'));
    const source = sub['source'];
    const url = tomlString(source?.['url']) ?? '';
    return [pypi(name, version, dev, source !== undefined && !PYPI.test(url))];
  });
}

const PipfileEntry = z.looseObject({ version: z.string().optional(), index: z.string().optional() });
const Pipfile = z.looseObject({
  _meta: z.looseObject({ sources: z.array(z.looseObject({ name: z.string(), url: z.string() })).optional() }),
  default: z.record(z.string(), z.unknown()).optional(),
  develop: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Pipfile.lock's `default` and `develop` (dev) packages. Without an `index`, an entry may come from any of the
 * sources: public only when every source is PyPI.
 */
export function parsePipfileLock(json: unknown): FoundPackage[] | null {
  const parsed = Pipfile.safeParse(json);
  if (!parsed.success) return null;
  const sources = new Map((parsed.data._meta.sources ?? []).map((s) => [s.name, PYPI.test(s.url)]));
  const allPypi = [...sources.values()].every(Boolean);
  const read = (group: Record<string, unknown> | undefined, dev: boolean): FoundPackage[] =>
    Object.entries(group ?? {}).flatMap(([name, raw]) => {
      const entry = PipfileEntry.safeParse(raw);
      const version = entry.success ? entry.data.version : undefined;
      if (!entry.success || version === undefined || !version.startsWith('==')) return [];
      const index = entry.data.index;
      const elsewhere = ['git', 'path', 'file', 'editable'].some((key) => key in entry.data);
      const fromPypi = index === undefined ? allPypi : sources.get(index) === true;
      return [pypi(name, version.slice(2), dev, elsewhere || !fromPypi)];
    });
  return [...read(parsed.data.default, false), ...read(parsed.data.develop, true)];
}

const PIN =
  /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[A-Za-z0-9,._ -]*\])?\s*===?\s*([A-Za-z0-9.!+_-]{1,128})(?:\s*;.*)?$/;
const INDEX_OPTION = /^(?:-i|--index-url|--extra-index-url|-f|--find-links)(?:\s+|=)(\S+)/;

/** A requirements file's pins; `requirements-dev.txt` and the like (dev, test) are dev. */
export function parseRequirements(text: string, file: string): FoundPackage[] {
  const dev = /(?:^|[-_.])(?:dev|test|tests)(?:[-_.]|$)/.test(file.replace(/^requirements/, ''));
  const lines = splitLines(text.replace(/\\\r?\n/g, ' '));
  let otherIndex = false;
  const pins: { name: string; version: string }[] = [];
  for (const raw of lines) {
    const line = withoutHashComment(raw).trim();
    if (line === '') continue;
    const option = INDEX_OPTION.exec(line);
    if (option) {
      if (!PYPI.test(option[1] ?? '')) otherIndex = true;
      continue;
    }
    // Hashes after the pin don't change it: dropped word by word, linear however many spaces separate them.
    const words = line.split(/\s+/).filter((word) => !word.startsWith('--hash='));
    const pin = PIN.exec(words.join(' '));
    if (pin && NAME.test(pin[1] ?? '')) pins.push({ name: pin[1] ?? '', version: pin[2] ?? '' });
  }
  return pins.map(({ name, version }) => pypi(name, version, dev, otherIndex));
}
