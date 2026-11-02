import { describe, expect, it } from 'vitest';

import { trustPromptBox, type TrustPromptPlugin } from '../../../packages/core/src/plugins/registry/trust-text';
import { pluginBox } from '../src/main/confirm-plugin';

// Review of #509 item 3: the core counts the trust prompt against askOnce's limits from its own rendering of the box.
// That rendering must be main's, word for word and escaping included, or a prompt the core passed could be refused by
// main (or the reverse). Every kind of box is compared here.

const ACME = { name: 'Acme  Data', github: 'acme', url: 'https://github.com/acme' };
const base: TrustPromptPlugin = {
  id: 'csv-files',
  name: 'CSV "files"',
  version: '0.2.0',
  update: false,
  source: 'registry',
  publisher: ACME,
  repository: 'https://github.com/acme/csv-driver',
  license: 'MIT',
  claims: {
    engines: [{ engine: 'csv', displayName: `C${String.fromCodePoint(0x202e)}SV` }],
    urlSchemes: ['csv'],
    fileExtensions: ['csv', 'tsv'],
    features: ['explainPlan', 'processList', 'killProcess'],
  },
  conformance: {
    suite: '2.48.0',
    ranAt: '2026-11-01T10:00:00Z',
    platform: 'linux-x64',
    engines: {
      csv: {
        passed: ['connect'],
        skipped: [],
        failed: Array.from({ length: 10 }, (_, i) => ({ group: `group\n${i}`, test: 't' })),
      },
    },
  },
  archiveSha256: 'a'.repeat(64),
  previous: null,
};

const cases: [string, TrustPromptPlugin][] = [
  ['a first install', base],
  ['a file', { ...base, source: 'file', publisher: null }],
  ['no conformance', { ...base, conformance: null, license: null, repository: null }],
  [
    'an update with changes',
    {
      ...base,
      update: true,
      previous: {
        publisher: { name: 'Old', github: 'old', url: 'https://github.com/old' },
        source: 'file',
        claims: { engines: [], urlSchemes: [], fileExtensions: ['csv'], features: [] },
      },
    },
  ],
];

describe('the core’s trust prompt text', () => {
  it.each(cases)('matches main’s box for %s, on each platform', (_name, plugin) => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const main = pluginBox(plugin, platform);
      const core = trustPromptBox(plugin, platform);
      expect({ title: core.title, message: core.message, detail: core.detail.join('\n') }, platform).toEqual({
        title: main.title,
        message: main.message,
        detail: main.detail,
      });
    }
  });
});
