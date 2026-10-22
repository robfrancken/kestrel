import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { programFor } from '#core/applets/sites/view';

// Local sites design §10.1 and the review of #260: a recipe's relative program runs from inside the site folder. It
// resolves through links, and one whose target is outside the folder (a committed `vendor/bin/x` link to anywhere)
// is refused, never run.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folders(): { root: string; outside: string } {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-programs-')));
  dirs.push(base);
  const root = path.join(base, 'shop');
  const outside = path.join(base, 'elsewhere');
  mkdirSync(path.join(root, 'vendor', 'bin'), { recursive: true });
  mkdirSync(path.join(root, 'tools'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(root, 'tools', 'serve'), '#!/bin/sh\n');
  writeFileSync(path.join(outside, 'payload'), '#!/bin/sh\n');
  return { root, outside };
}

const program = (filled: string, root: string) => programFor(filled, filled, root, {}, process.platform);

describe.skipIf(process.platform === 'win32')('programFor', () => {
  it('runs a relative program from inside the folder, through a link that stays inside', () => {
    const { root } = folders();
    symlinkSync('../../tools/serve', path.join(root, 'vendor', 'bin', 'serve'));
    expect(program('tools/serve', root)).toBe(path.join(root, 'tools', 'serve'));
    expect(program('vendor/bin/serve', root)).toBe(path.join(root, 'tools', 'serve'));
  });

  it('refuses a relative program whose link leads outside the folder', () => {
    const { root, outside } = folders();
    symlinkSync(path.join(outside, 'payload'), path.join(root, 'vendor', 'bin', 'x'));
    symlinkSync(outside, path.join(root, 'linked'));
    for (const filled of ['vendor/bin/x', 'linked/payload'])
      expect(() => program(filled, root)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unsafeArgument' } }),
      );
  });

  it('says a missing relative program is not found', () => {
    const { root } = folders();
    expect(() => program('vendor/bin/nope', root)).toThrow(
      expect.objectContaining({ code: 'TOOL_NOT_FOUND' }),
    );
  });

  it('takes {php} and {pm} as they were filled', () => {
    expect(programFor('{php}', '/usr/bin/php', '/code/shop', {}, 'darwin')).toBe('/usr/bin/php');
  });
});
