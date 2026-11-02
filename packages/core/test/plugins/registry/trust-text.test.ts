import { describe, expect, it } from 'vitest';

import { parseIndex, type RegistryPlugin, type RegistryVersion } from '#core/plugins/registry/schema';
import { TRUST_PROMPT_LIMITS, trustPromptProblem, trustPromptText } from '#core/plugins/registry/trust-text';
import { sampleIndex } from '../fixtures/fake-registry';

// WP 5.2 §3.6: the trust prompt's lines for a listed version, which main wraps in its own sentences, and the limits
// `pnpm plugins:registry check` holds every listing to (askOnce's: 40 lines, 2,048 characters).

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

describe('trustPromptText', () => {
  it('lists the name and version, publisher, repository, licence, engines, what it opens and its conformance', () => {
    expect(trustPromptText(plugin, base).split('\n')).toEqual([
      'CSV files 0.1.0',
      'Publisher: The Octocat (github.com/octocat)',
      'Repository: https://github.com/octocat/suite-driver-csv',
      'Licence: MIT',
      'Engines: CSV files (csv)',
      'Opens: .csv files',
      'Conformance: no results recorded.',
    ]);
  });

  it('names URL schemes, every engine and each server read in words, and leaves out what it doesn’t claim', () => {
    const version = withClaims({
      engines: [
        { engine: 'csv', displayName: 'CSV files' },
        { engine: 'tsv', displayName: 'TSV files' },
      ],
      urlSchemes: ['csv'],
      fileExtensions: [],
      features: ['explainAnalyze', 'processList'],
    });
    const lines = trustPromptText(plugin, version).split('\n');
    expect(lines).toContain('Engines: CSV files (csv), TSV files (tsv)');
    expect(lines).toContain('Opens: csv:// links');
    expect(lines).toContain(
      'Reads from the server: query plans with timing, which run the query, server activity',
    );

    const bare = trustPromptText(plugin, withClaims({ fileExtensions: [] }));
    expect(bare).not.toContain('Opens:');
    expect(bare).not.toContain('Reads from the server:');
  });

  it('sums the conformance checks that passed and were skipped, or names the failed groups once each', () => {
    const passed = conformance({
      csv: {
        passed: ['connect', 'errors'],
        skipped: [{ group: 'transactions', reason: 'none' }],
        failed: [],
      },
      tsv: { passed: ['connect'], skipped: [], failed: [] },
    });
    expect(trustPromptText(plugin, passed)).toMatch(/\nConformance: passed 3 checks, skipped 1\.$/);

    const failed = conformance({
      csv: {
        passed: [],
        skipped: [],
        failed: [
          { group: 'cancel', test: 'cancels within 2 s' },
          { group: 'cancel', test: 'cancels twice' },
          { group: 'errors', test: 'maps syntax errors' },
        ],
      },
    });
    expect(trustPromptText(plugin, failed)).toMatch(/\nConformance: failed 3 checks: cancel, errors\.$/);
  });
});

describe('trustPromptProblem', () => {
  it('passes a normal listing', () => {
    expect(trustPromptProblem(trustPromptText(plugin, base))).toBeNull();
  });

  it('refuses more than 2,048 characters, counted over the lines as askOnce counts them', () => {
    const line = 'x'.repeat(TRUST_PROMPT_LIMITS.chars / 2);
    expect(trustPromptProblem(`${line}\n${line}`)).toBeNull();
    expect(trustPromptProblem(`${line}\n${line}x`)).toBe('the trust prompt is 2,049 characters, over 2,048');
  });

  it('refuses more than 40 lines', () => {
    const lines = (count: number) => Array.from({ length: count }, () => 'line').join('\n');
    expect(trustPromptProblem(lines(TRUST_PROMPT_LIMITS.lines))).toBeNull();
    expect(trustPromptProblem(lines(TRUST_PROMPT_LIMITS.lines + 1))).toBe(
      'the trust prompt is 41 lines, over 40',
    );
  });

  it('refuses a listing the schema allows whose engines, links and files make the prompt too long', () => {
    const version = withClaims({
      engines: Array.from({ length: 8 }, (_, n) => ({
        engine: `engine-${n}`,
        displayName: `${'Long name '.repeat(6)}${n}`,
      })),
      urlSchemes: Array.from({ length: 32 }, (_, n) => `scheme-number-${String(n).padStart(2, '0')}`),
      fileExtensions: Array.from({ length: 64 }, (_, n) => `extension${String(n).padStart(2, '0')}`),
    });
    expect(trustPromptProblem(trustPromptText(plugin, version))).toMatch(/characters, over 2,048$/);
  });
});
