import type { ManagedRuntime } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  installPercent,
  installText,
  megabytes,
  runtimeGroups,
  runtimeKey,
  runtimeRowId,
} from '../composables/runtimes';

// The runtimes panel's rules (local sites Phase 3 plan §3.1): the rows grouped by kind in the contract's order with the
// newest first, sizes in megabytes, and how far an install is.

const runtime = (kind: ManagedRuntime['kind'], version: string): ManagedRuntime => ({
  kind,
  version,
  line: version.split('.')[0]!,
  size: 21_400_000,
  diskBytes: null,
  state: 'available',
  update: null,
  inUse: false,
  host: 'dl.static-php.dev',
  licence: 'PHP-3.01',
});

const t = (key: string, params?: Record<string, unknown>) =>
  `${key}${params ? ` ${JSON.stringify(params)}` : ''}`;

describe('the runtimes panel', () => {
  it('keys a runtime by kind and version, and names its row for the test ids', () => {
    expect(runtimeKey(runtime('php', '8.5.8'))).toBe('php@8.5.8');
    expect(runtimeRowId(runtime('php', '8.5.8'))).toBe('php-8.5.8');
  });

  it('groups by kind in the contract’s order, newest first, and leaves out empty kinds', () => {
    const groups = runtimeGroups([
      runtime('node', '22.21.1'),
      runtime('php', '8.4.23'),
      runtime('php', '8.10.0'),
      runtime('php', '8.5.8'),
    ]);
    expect(groups.map((group) => group.kind)).toEqual(['php', 'node']);
    expect(groups[0]!.rows.map((row) => row.version)).toEqual(['8.10.0', '8.5.8', '8.4.23']);
  });

  it('shows sizes in megabytes', () => {
    expect(megabytes(22_100_000, 'en')).toBe('22.1 MB');
    expect(megabytes(48_100_000, 'en')).toBe('48.1 MB');
  });

  it('puts the download at up to 90%, then each later step above it', () => {
    expect(installPercent({ step: 'download', received: 0, total: 0 })).toBe(0);
    expect(installPercent({ step: 'download', received: 50, total: 100 })).toBe(45);
    expect(installPercent({ step: 'download', received: 200, total: 100 })).toBe(90);
    expect(installPercent({ step: 'verify', received: 100, total: 100 })).toBe(92);
    expect(installPercent({ step: 'extract', received: 100, total: 100 })).toBe(96);
    expect(installPercent({ step: 'probe', received: 100, total: 100 })).toBe(99);
    expect(installText(t, { step: 'download', received: 25, total: 100 })).toBe(
      'sites.runtimes.step.download {"percent":25}',
    );
    expect(installText(t, { step: 'verify', received: 100, total: 100 })).toBe('sites.runtimes.step.verify');
  });
});
