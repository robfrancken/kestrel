import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SnippetFileEntry } from '@suite/contracts';
import { afterAll, expect } from 'vitest';

import { contract } from './_harness';

// snippets.* (WP 5.13): snippet files at a path the user chose. The library itself is the setting snippets.library.
// The core reads and writes the disk and checks main's grants; the mock keeps files in memory and reads its fixture
// from a path it never wrote.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-snippets-'));
  dirs.push(dir);
  return dir;
}

const entry = (name: string, prefix: string | null): SnippetFileEntry => ({
  name,
  prefix,
  description: '',
  body: 'SELECT * FROM ${1:table} LIMIT ${2:100}',
});

contract('snippets', ({ test }) => {
  test(
    'writes a chosen file and reads it back',
    async ({ core, target, chooseFiles }) => {
      const file = path.join(folder(), 'snippets.json');
      const snippets = [entry('Select all', 'selall'), entry('Count', null)];
      if (target === 'core')
        await expect(core.snippets.writeFile({ path: file, snippets })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([file], 'write');
      expect(await core.snippets.writeFile({ path: file, snippets })).toBeNull();
      if (target === 'core') expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, snippets });
      await chooseFiles([file], 'read');
      expect(await core.snippets.readFile({ path: file })).toEqual({ snippets, skipped: 0 });
    },
    { mockOnly: '5.13' },
  );

  test(
    'reads a file, skipping and counting the entries that do not fit',
    async ({ core, target, chooseFiles }) => {
      const file = path.join(folder(), 'team.json');
      const valid = [1, 2, 3, 4, 5, 6].map((n) => entry(`Snippet ${n}`, `s${n}`));
      writeFileSync(file, JSON.stringify({ version: 1, snippets: [...valid, { name: 'No body' }] }));
      if (target === 'core')
        await expect(core.snippets.readFile({ path: file })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([file], 'read');
      const read = await core.snippets.readFile({ path: file });
      // The mock never sees the disk: the path is new to it, so it reads its fixture (also six snippets, one skipped).
      if (target === 'core') expect(read).toEqual({ snippets: valid, skipped: 1 });
      else expect(read).toMatchObject({ skipped: 1, snippets: expect.any(Array) as unknown });
      expect(read.snippets).toHaveLength(6);
    },
    { mockOnly: '5.13' },
  );
});
