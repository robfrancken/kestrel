import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MONITOR_LOG_KINDS, type MonitorLogKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { logPipeline } from '../index';
import type { ParseContext } from '../types';

// Monitor applet design §6, Unit (logs): each parser's fixtures in packages/core/test/logs/fixtures/<kind>/*.log,
// through the whole pipeline (parse, a quiet cycle's flush, redact, fingerprint), against the golden *.json beside
// each. The fixtures plant secrets; none of them may come out. A Docker fixture's image is its file name.

const FIXTURES = fileURLToPath(new URL('../../../test/logs/fixtures', import.meta.url));
const CTX: ParseContext = {
  readAt: '2026-11-14T10:05:00.000Z',
  offsetMinutes: 60,
  appRoot: '/var/www/shop/current',
};

/** Every secret a fixture plants. */
const PLANTED = [
  'hunter2-hunter2',
  't-998877',
  'k-778899',
  '6f1c0a7e2b9d4f3a8c5e1b7d0f2a4c6e',
  'tok-998877665544',
  'whsec_5f2b9c7e1a2b3c4d5e6f7a8b9c0d1e2f',
  'sk_live_5f2b9c7e1a2b3c4d5e6f7a8b',
  'abc123def456',
  '$2y$10$abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQ',
];

function run(kind: MonitorLogKind, text: string, image: string | null) {
  const ctx = { ...CTX, image };
  const first = logPipeline.parse(kind, text, null, ctx);
  const entries = [...first.entries, ...logPipeline.parse(kind, '', first.carry, ctx).entries];
  return entries.map((entry) => {
    const redacted = logPipeline.redact(entry, kind);
    return { ...redacted, fingerprint: logPipeline.fingerprint(redacted, kind, CTX.appRoot) };
  });
}

const kinds = readdirSync(FIXTURES) as MonitorLogKind[];
const filesOf = (kind: MonitorLogKind, extension: string): string[] =>
  readdirSync(path.join(FIXTURES, kind)).filter((name) => name.endsWith(extension));
const cases = kinds.flatMap((kind) => filesOf(kind, '.log').map((file) => ({ kind, file })));

describe('the fixtures', () => {
  it('cover every log kind, each in its own folder', () => {
    expect([...kinds].sort()).toEqual([...MONITOR_LOG_KINDS].sort());
  });

  // The inputs are the test: a folder with only goldens (a `.log` left out of a commit) must fail, never pass empty.
  it('give every kind an input, and every golden its input', () => {
    for (const kind of kinds) {
      expect(filesOf(kind, '.log'), kind).not.toEqual([]);
      for (const golden of filesOf(kind, '.json'))
        expect(filesOf(kind, '.log'), `${kind}/${golden}`).toContain(golden.replace(/\.json$/, '.log'));
    }
  });

  for (const { kind, file } of cases)
    it(`${kind}/${file}`, async () => {
      const text = readFileSync(path.join(FIXTURES, kind, file), 'utf8');
      const out = run(kind, text, kind === 'docker' ? path.basename(file, '.log') : null);
      expect(out.length).toBeGreaterThan(0);
      const json = `${JSON.stringify(out, null, 2)}\n`;
      for (const secret of PLANTED) expect(json, secret).not.toContain(secret);
      await expect(json).toMatchFileSnapshot(path.join(FIXTURES, kind, file.replace(/\.log$/, '.json')));
    });
});
