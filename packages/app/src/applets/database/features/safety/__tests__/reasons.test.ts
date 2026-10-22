import { SafetyReasonSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { reasonKey } from '../composables/reasons';
import catalog from '../locales/en.json';

// Every reason the gate can give has a plain-word label (spec 02 §2.8), including revokesAccess (WP 5.11, K1).

describe('reason labels', () => {
  it.each(SafetyReasonSchema.options)('labels %s', (reason) => {
    const [, group, key] = reasonKey(reason).split('.');
    const labels = catalog.safety[group as 'reason'] as Record<string, string>;
    expect(labels[key ?? '']).toEqual(expect.any(String));
  });
});
