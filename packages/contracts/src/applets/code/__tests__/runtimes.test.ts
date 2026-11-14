import { describe, expect, it } from 'vitest';

import { CORE_METHODS } from '#contracts/methods';
import { MAX_RUNTIMES, PhpRuntimeSchema } from '#contracts/runtimes';
import { CODE_FAILURE_STATUSES, CODE_STATUS_CODES } from '../events';
import { CodePhpRuntimeSchema } from '../runtimes';

// ROADMAP "Run through Lerd's containerised PHP" (2.77.0): code.runtimes lists the PHP runtimes for code.phpBinary's
// picker, each with whether it can run code; Lerd's wrapper can, and still never serves (`usable` false). A wrapper run
// whose container can't reach the folder fails `folderUnreachable`. The runtime types moved to a shared module.

const herd = {
  binary: '/Users/me/Library/Application Support/Herd/bin/php',
  version: '8.4.3',
  source: 'herd',
};
const lerd = { binary: '/Users/me/.local/share/lerd/bin/php', version: '', source: 'path' };

describe('code.runtimes', () => {
  it('lists runtimes with whether each runs code, a Lerd wrapper among them', () => {
    const runtimes = CORE_METHODS['code.runtimes'];
    expect(runtimes.params.parse({})).toEqual({});
    expect(runtimes.params.parse({ refresh: true })).toEqual({ refresh: true });
    expect(runtimes.params.safeParse({ refresh: true, binary: '/x' }).success).toBe(false);
    const php = [
      { ...herd, wrapper: null, usable: true, runsCode: true },
      { ...lerd, wrapper: 'lerd', usable: false, runsCode: true },
      { ...lerd, binary: '/code/shop/vendor/bin/sail', wrapper: 'sail', usable: false, runsCode: false },
    ];
    expect(runtimes.result.parse({ php })).toEqual({ php });
    expect(
      runtimes.result.safeParse({ php: Array.from({ length: MAX_RUNTIMES + 1 }, () => php[0]) }).success,
    ).toBe(false);
  });

  it('is a PHP runtime as sites lists it, plus runsCode', () => {
    expect(CodePhpRuntimeSchema.safeParse({ ...herd, wrapper: null, usable: true }).success).toBe(false);
    const runtime = { ...herd, wrapper: null, usable: true };
    expect(PhpRuntimeSchema.parse(runtime)).toEqual(runtime);
    expect(CORE_METHODS['sites.runtimes'].result.parse({ php: [runtime], node: [] }).php).toEqual([runtime]);
  });

  it('fails a run whose folder Lerd’s container can’t reach', () => {
    expect(CODE_STATUS_CODES).toContain('folderUnreachable');
    expect(CODE_FAILURE_STATUSES.has('folderUnreachable')).toBe(true);
  });
});
