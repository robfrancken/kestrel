import { describe, expect, it } from 'vitest';

import { MAX_SEQUENCE, parseIndex } from '#core/plugins/registry/schema';
import { RegistryError } from '#core/plugins/registry/signature';
import { sampleIndex } from '../fixtures/fake-registry';

// WP 5.2 §3.1 (approval change 2): every rule of the list, refused once.

const NOW = new Date('2026-11-01T00:00:00Z');
const ORIGIN = 'https://github.com';
type Index = ReturnType<typeof sampleIndex> & { plugins: Record<string, unknown>[] };

const parse = (index: object) => parseIndex(JSON.stringify(index), { now: NOW });
const reasonOf = (index: object): string | null => {
  try {
    parse(index);
    return null;
  } catch (error) {
    return error instanceof RegistryError ? error.reason : String(error);
  }
};
const base = (): Index => sampleIndex(ORIGIN, { now: NOW }) as Index;
type Plugin = { versions: { artifacts: { url: string; size: number }[]; claims: { features: string[] } }[] };
const firstPlugin = (index: Index): Plugin => index.plugins[0] as unknown as Plugin;

describe('parseIndex', () => {
  it('parses the sample list, sequence 2^31 and generatedAt 23 h ahead', () => {
    expect(parse(base()).plugins).toHaveLength(1);
    expect(reasonOf({ ...base(), sequence: MAX_SEQUENCE })).toBeNull();
    const ahead = new Date(NOW.getTime() + 23 * 60 * 60 * 1000);
    expect(reasonOf({ ...base(), generatedAt: ahead.toISOString() })).toBeNull();
  });

  it('refuses each broken rule as invalid', () => {
    const broken: [string, (index: Index) => void][] = [
      [
        'a 51st version',
        (i) => {
          const plugin = firstPlugin(i) as unknown as { versions: { version: string }[] };
          plugin.versions = Array.from(
            { length: 51 },
            (_, n) => ({ ...plugin.versions[0], version: `0.${n}.0` }) as never,
          );
        },
      ],
      [
        'an artifact on another repository',
        (i) => {
          const artifact = firstPlugin(i).versions[0]?.artifacts[0];
          if (artifact) artifact.url = artifact.url.replace('/octocat/suite-driver-csv/', '/mallory/other/');
        },
      ],
      [
        '.. in a tag',
        (i) => {
          const artifact = firstPlugin(i).versions[0]?.artifacts[0];
          if (artifact) artifact.url = artifact.url.replace('/download/v0.1.0/', '/download/../');
        },
      ],
      [
        'a 257 MiB artifact',
        (i) => {
          const artifact = firstPlugin(i).versions[0]?.artifacts[0];
          if (artifact) artifact.size = 257 * 1024 * 1024;
        },
      ],
      [
        'expiresAt 181 days after generatedAt',
        (i) => {
          i['expiresAt'] = new Date(NOW.getTime() + 181 * 24 * 60 * 60 * 1000).toISOString();
        },
      ],
      [
        'a sequence of 2^31 + 1',
        (i) => {
          i['sequence'] = MAX_SEQUENCE + 1;
        },
      ],
      [
        'generatedAt 25 h after now',
        (i) => {
          i['generatedAt'] = new Date(NOW.getTime() + 25 * 60 * 60 * 1000).toISOString();
          i['expiresAt'] = new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
        },
      ],
      [
        'duplicate ids',
        (i) => {
          i.plugins.push(i.plugins[0] as Record<string, unknown>);
        },
      ],
      [
        'an unknown feature',
        (i) => {
          const claims = firstPlugin(i).versions[0]?.claims;
          if (claims) claims.features = ['killProcess'];
        },
      ],
    ];
    for (const [name, change] of broken) {
      const index = base();
      change(index);
      expect(reasonOf(index), name).toBe('invalid');
    }
  });
});
