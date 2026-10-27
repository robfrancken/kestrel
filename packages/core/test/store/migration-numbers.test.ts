import { readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from '#core/store/sqlite/migrate';

// The migrations folder's numbering (spec 01 §4.6): one file per version, from 1 with none skipped. Two branches that
// each add the next migration both take its number (dev briefly had two 022s); the store would then record only one of
// them in schema_migrations, and a database that ran the other would never run it.

const FOLDER = path.join(import.meta.dirname, '../../src/store/migrations');

/** What is wrong with these file names' numbers: a file without one, a number two files share, or one skipped. */
function numberingProblems(files: readonly string[]): string[] {
  const problems: string[] = [];
  const byVersion = new Map<number, string[]>();
  for (const file of files) {
    const version = Number(/^(\d+)-/.exec(file)?.[1]);
    if (!Number.isInteger(version) || version < 1) {
      problems.push(`${file} has no version number`);
      continue;
    }
    byVersion.set(version, [...(byVersion.get(version) ?? []), file]);
  }
  for (const [version, named] of byVersion)
    if (named.length > 1) problems.push(`${version} is taken by ${named.join(' and ')}`);
  const highest = Math.max(0, ...byVersion.keys());
  for (let version = 1; version <= highest; version++)
    if (!byVersion.has(version)) problems.push(`${version} is skipped`);
  return problems;
}

describe('the migrations folder', () => {
  const files = readdirSync(FOLDER).filter((file) => file.endsWith('.sql'));

  it('numbers its files from 1, one file per number, none skipped', () => {
    expect(files.length).toBeGreaterThan(0);
    expect(numberingProblems(files)).toEqual([]);
  });

  it('is what the store runs, file for file', () => {
    expect(MIGRATIONS.map(({ name }) => `${name}.sql`)).toEqual([...files].sort());
  });
});

describe('numberingProblems', () => {
  it('finds a number two files share, a skipped one, and a file without one', () => {
    expect(
      numberingProblems(['001-initial.sql', '002-a.sql', '002-b.sql', '004-c.sql', 'notes.sql']),
    ).toEqual(['notes.sql has no version number', '2 is taken by 002-a.sql and 002-b.sql', '3 is skipped']);
  });
});
