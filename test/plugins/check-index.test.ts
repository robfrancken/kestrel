import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { indexProblems } from './check-index';

// WP 5.2 §3.2: `pnpm plugins:registry check <index.json>` runs this file with the list's path in SUITE_REGISTRY_INDEX.
// The core's own parseIndex and the trust prompt's limits decide; a failure names the rule, or the driver and version.

const listPath = process.env['SUITE_REGISTRY_INDEX'];
const fixture = (name: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

// Unset (any run but `check`), the list's test is skipped under a name that says how to run it.
describe.skipIf(!listPath)(
  listPath
    ? `the list in ${listPath}`
    : 'no list: SUITE_REGISTRY_INDEX is unset, run `pnpm plugins:registry check <index.json>`',
  () => {
    it('can be signed', () => {
      expect(indexProblems(readFileSync(listPath ?? '', 'utf8'))).toEqual([]);
    });
  },
);

describe('the check', () => {
  it('passes the fixture list', () => {
    expect(indexProblems(fixture('index.json'))).toEqual([]);
  });

  it('fails a list with an artifact on another repository, naming the rule', () => {
    expect(indexProblems(fixture('other-repository.json'))).toEqual([
      'csv-files 0.2.0 (linux-x64): the artifact is in another repository.',
    ]);
  });

  it('fails a listing whose trust prompt passes 2,048 characters, naming the driver and version', () => {
    const problems = indexProblems(fixture('long-trust-prompt.json'));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^wordy-files 1\.0\.0: the trust prompt is [\d,]+ characters, over 2,048\.$/);
  });

  it('names broken JSON', () => {
    expect(indexProblems('{"format": 1,')).toEqual(["The registry list isn't valid JSON."]);
  });
});
