import { DEFAULT_SAFETY_LADDER, type EnvironmentPolicy } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import en from '../locales/en.json';
import { protectionLevel, protectionSentence } from '../composables/protection';

// UI design pass, UI-9: an environment's protection as words, from its effective policy.

function t(key: string, params: Record<string, unknown> = {}): string {
  const found = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], en);
  if (typeof found !== 'string') throw new Error(`missing ${key}`);
  return found.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));
}

const sentence = (policy: EnvironmentPolicy): string =>
  protectionSentence({ rungs: policy, flags: { readOnlyByDefault: policy.readOnlyByDefault } }, t, 'en');

describe('protectionSentence', () => {
  it('says what runs freely and what asks first, lightest first', () => {
    expect(sentence(DEFAULT_SAFETY_LADDER.local)).toBe(
      'Changes and deploys run freely. Deletions ask you to confirm.',
    );
    expect(sentence(DEFAULT_SAFETY_LADDER.staging)).toBe(
      'Changes and deploys ask you to confirm. Deletions need you to type the name.',
    );
  });

  it('starts with read-only code runs, and names a blocked action', () => {
    expect(sentence({ ...DEFAULT_SAFETY_LADDER.production, deploy: 'block' })).toBe(
      'Code runs start read-only. Changes show a preview first. Deletions need you to type the name. Deploys are blocked.',
    );
  });

  it('joins three subjects as a list', () => {
    expect(sentence({ ...DEFAULT_SAFETY_LADDER.local, destructive: 'allow' })).toBe(
      'Changes, deletions, and deploys run freely.',
    );
  });
});

// Board ProjPage v2: the environment card's badge says the protection in two words; the sentence is its tooltip.
describe('protectionLevel', () => {
  const level = (policy: EnvironmentPolicy) =>
    protectionLevel({ rungs: policy, flags: { readOnlyByDefault: policy.readOnlyByDefault } });

  it('says Runs freely, Asks first or Read-only', () => {
    expect(level(DEFAULT_SAFETY_LADDER.local)).toBe('free');
    expect(level(DEFAULT_SAFETY_LADDER.staging)).toBe('asks');
    expect(level(DEFAULT_SAFETY_LADDER.production)).toBe('readOnly');
    expect(level({ ...DEFAULT_SAFETY_LADDER.local, write: 'preview' })).toBe('asks');
  });
});
