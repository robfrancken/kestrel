import { describe, expect, it } from 'vitest';

import { parseIndex, type RegistryPlugin, type RegistryVersion } from '#core/plugins/registry/schema';
import {
  listingPrompt,
  TRUST_PROMPT_LIMITS,
  worstUpdatePrompt,
  trustPromptBox,
  trustPromptPieces,
  trustPromptProblem,
} from '#core/plugins/registry/trust-text';
import { sampleIndex } from '../fixtures/fake-registry';

// WP 5.2 §3.6 (review of #509 item 3): the trust prompt as main's box words it, which askOnce and
// `pnpm plugins:registry check` count against askOnce's limits (40 lines, 2,048 characters).

const NOW = new Date('2026-11-01T00:00:00Z');
const [plugin] = parseIndex(JSON.stringify(sampleIndex('https://github.com', { now: NOW })), { now: NOW })
  .plugins as [RegistryPlugin];
const base = plugin.versions[0] as RegistryVersion;
const withClaims = (claims: Partial<RegistryVersion['claims']>): RegistryVersion => ({
  ...base,
  claims: { ...base.claims, ...claims },
});
const conformance = (engines: NonNullable<RegistryVersion['conformance']>['engines']): RegistryVersion => ({
  ...base,
  conformance: { suite: '2.48.0', ranAt: NOW.toISOString(), platform: 'linux-x64', engines },
});

const box = (version: RegistryVersion, platform: NodeJS.Platform = 'linux') =>
  trustPromptBox(listingPrompt(plugin, version), platform);

describe('trustPromptBox', () => {
  it('words a listed version as main does: name, id and version, publisher, repository, licence, engines, opens', () => {
    const { title, message, detail } = box(base);
    expect(title).toBe('Install this driver?');
    expect(message).toBe('"CSV files" (csv-files) 0.1.0 runs on this computer as you.');
    expect(detail).toEqual(
      expect.arrayContaining([
        'Publisher: "The Octocat" (github.com/octocat)',
        'Repository: https://github.com/octocat/suite-driver-csv',
        'Licence: "MIT"',
        'Engines: "CSV files" (csv)',
        'Opens: .csv files',
        'Conformance: no results recorded.',
      ]),
    );
    expect(box(base, 'darwin').detail.length).toBe(detail.length - 1);
  });

  it('counts conformance groups as groups, and names failed groups quoted', () => {
    const passed = conformance({
      csv: {
        passed: ['connect', 'errors', 'streaming'],
        skipped: [{ group: 'transactions', reason: 'x' }],
        failed: [],
      },
    });
    expect(box(passed).detail).toContain('Conformance: 3 groups passed, 1 skipped.');
    const failed = conformance({
      csv: {
        passed: [],
        skipped: [],
        failed: [
          { group: 'cancel', test: 'a' },
          { group: 'cancel', test: 'b' },
          { group: 'errors', test: 'c' },
        ],
      },
    });
    expect(box(failed).detail).toContain('Conformance: 3 checks failed, in "cancel", "errors".');
  });

  it('a file shows the unknown-publisher line and no repository or licence', () => {
    const { title, detail } = trustPromptBox(
      { ...listingPrompt(plugin, base), source: 'file', publisher: null },
      'linux',
    );
    expect(title).toBe('Install a driver from an unknown publisher?');
    expect(detail.some((line) => line.startsWith('Repository:') || line.startsWith('Licence:'))).toBe(false);
  });
});

describe('trustPromptPieces and trustPromptProblem', () => {
  it('counts each line once and every character main shows', () => {
    const { title, message, detail } = box(base);
    const pieces = trustPromptPieces(listingPrompt(plugin, base), 'linux');
    expect(pieces).toHaveLength(2 + detail.length);
    expect(pieces.join('').length).toBe([title, message, detail.join('\n')].join('').length);
    expect(trustPromptProblem(pieces)).toBeNull();
  });

  it('refuses more than 2,048 characters, or more than 40 lines', () => {
    expect(trustPromptProblem(['x'.repeat(1024), 'x'.repeat(1024)])).toBeNull();
    expect(trustPromptProblem(['x'.repeat(1024), 'x'.repeat(1025)])).toBe(
      'the trust prompt is 2,049 characters, over 2,048',
    );
    expect(trustPromptProblem(Array.from({ length: TRUST_PROMPT_LIMITS.lines }, () => 'x'))).toBeNull();
    expect(trustPromptProblem(Array.from({ length: TRUST_PROMPT_LIMITS.lines + 1 }, () => 'x'))).toBe(
      'the trust prompt is 41 lines, over 40',
    );
  });

  it('a listing whose many links and files would overflow the box is refused', () => {
    const huge = withClaims({
      urlSchemes: Array.from({ length: 32 }, (_, i) => `s${String(i).padStart(2, '0')}`.padEnd(32, 'x')),
      fileExtensions: Array.from({ length: 40 }, (_, i) => `e${String(i).padStart(2, '0')}`.padEnd(16, 'x')),
    });
    expect(trustPromptProblem(trustPromptPieces(listingPrompt(plugin, huge), 'linux'))).toMatch(/characters/);
  });
});

describe('worstUpdatePrompt', () => {
  it('is the longest box a version can show: an update from another publisher’s file, every claim new', () => {
    const first = trustPromptPieces(listingPrompt(plugin, base), 'linux');
    const update = trustPromptPieces(worstUpdatePrompt(plugin, base), 'linux');
    expect(update.join('').length).toBeGreaterThan(first.join('').length);
    expect(update.join('')).toContain('What changed since you trusted it:');
    expect(update.join('')).toContain('It now comes from the driver registry, not a file.');
  });
});
