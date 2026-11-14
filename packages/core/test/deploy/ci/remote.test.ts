import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { ciKeyPair } from '#core/applets/deploy/ci/keys';
import { readCi, readCiJump, writeCi, writeCiJump } from '#core/applets/deploy/ci/remote';
import { ciJumpKeyLine, ciKeyLine, hostKeyLine } from '#core/applets/deploy/ci/render';
import { localSession } from '../local-shell';

// Deploy Phase 4 plan §3.6 (DEPLOY-43): what push-to-deploy reads and writes on the Server, as the deploy user, in its
// own session (root writes nothing under a home, DEPLOY-37): the deploy script (0700), and the one key line in its
// ~/.ssh/authorized_keys (0600) whose comment names the environment. Other keys stay as they are; a link where a file
// or folder goes stops it. The scripts run here in the local shell, as the deploy user's would.

const exe = brand.executableName;
const root = mkdtempSync(path.join(tmpdir(), 'suite-ci-remote-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let home = '';
const session = () => localSession({ PATH: '/usr/bin:/bin', HOME: home });
const keys = () => path.join(home, '.ssh', 'authorized_keys');
const OTHER = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEDq2YwdpoRK1h056y8Ht/n9Ws4/heeS0NPElT0W3Rw ada@laptop';
const mode = (file: string) => (statSync(file).mode & 0o777).toString(8);

let n = 0;
beforeEach(() => {
  home = path.join(root, `home${++n}`);
  mkdirSync(path.join(home, '.ssh'), { recursive: true });
  writeFileSync(keys(), `${OTHER}\n`, { mode: 0o600 });
});

const lineFor = (environmentKey: string) =>
  ciKeyLine(home, environmentKey, ciKeyPair(`${exe}-ci-${environmentKey}`).publicKey);

describe.skipIf(process.platform === 'win32')('push-to-deploy on the Server', () => {
  it('reads nothing of its own on a Server without it, and the Server’s host keys as type and blob', async () => {
    const read = await readCi(session(), 'production');
    expect(read).toMatchObject({ home, script: null, keyLine: null });
    expect(read.hostKeys.every((key) => hostKeyLine(key) === key)).toBe(true);
  });

  it('installs the script and the key line, keeping the user’s other keys, and reads them back', async () => {
    const line = lineFor('production');
    await writeCi(session(), 'production', { keyLine: line, script: '#!/usr/bin/env bash\necho deploy\n' });
    const script = path.join(home, `.${exe}`, 'ci', 'deploy-production.sh');
    expect(readFileSync(script, 'utf8')).toBe('#!/usr/bin/env bash\necho deploy\n');
    expect(mode(script)).toBe('700');
    expect(mode(path.join(home, `.${exe}`, 'ci'))).toBe('700');
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n${line}\n`);
    expect(mode(keys())).toBe('600');
    expect(await readCi(session(), 'production')).toMatchObject({
      script: '#!/usr/bin/env bash\necho deploy\n',
      keyLine: line,
    });
    // Another environment's line is its own.
    expect((await readCi(session(), 'staging')).keyLine).toBeNull();
  });

  it('replaces only its own line on rotate, and removes it and the script on revoke', async () => {
    const staging = lineFor('staging');
    await writeCi(session(), 'staging', { keyLine: staging, script: 'staging\n' });
    await writeCi(session(), 'production', { keyLine: lineFor('production'), script: 'one\n' });
    const rotated = lineFor('production');
    await writeCi(session(), 'production', { keyLine: rotated, script: 'two\n' });
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n${staging}\n${rotated}\n`);
    await writeCi(session(), 'production', null);
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n${staging}\n`);
    expect(await readCi(session(), 'production')).toMatchObject({ script: null, keyLine: null });
    expect((await readCi(session(), 'staging')).keyLine).toBe(staging);
  });

  it('never takes a line whose forced command and comment name different environments as its own', async () => {
    const crossed = lineFor('production').replace('deploy-production.sh', 'deploy-staging.sh');
    writeFileSync(keys(), `${OTHER}\n${crossed}\n`);
    expect(await readCi(session(), 'production')).toMatchObject({ keyLine: null, keyLines: [crossed] });
  });

  it('reads every line ending in the environment’s comment, and revoke takes a widened one away', async () => {
    const widened = lineFor('production').replace(',no-pty', '');
    writeFileSync(keys(), `${OTHER}\n${widened}\n`);
    expect(await readCi(session(), 'production')).toMatchObject({ keyLine: null, keyLines: [widened] });
    await writeCi(session(), 'production', null);
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n`);
  });

  it('writes through no link: a linked authorized_keys stops it, and its target stays as it was', async () => {
    const target = path.join(root, `elsewhere${n}`);
    writeFileSync(target, 'theirs\n');
    rmSync(keys());
    symlinkSync(target, keys());
    await expect(
      writeCi(session(), 'production', { keyLine: lineFor('production'), script: 'x\n' }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(readFileSync(target, 'utf8')).toBe('theirs\n');
  });
});

// 2.69.0 (brief 2026-11-14, B3): a jump host's login gets one line for the same key, which only opens tunnels to the
// hosts it leads to. It goes in that login's own ~/.ssh/authorized_keys, beside its other keys and any Server line of
// the same environment (a jump host can be a Server too), neither of which it ever replaces.
describe.skipIf(process.platform === 'win32')('push-to-deploy on a jump host', () => {
  const jumpLine = (environmentKey: string) =>
    ciJumpKeyLine(environmentKey, ciKeyPair('x').publicKey, [{ host: 'web-1.internal', port: 22 }]);

  it('installs its line beside the login’s other keys and a Server line, reads it back, and revokes only it', async () => {
    const server = lineFor('production');
    await writeCi(session(), 'production', { keyLine: server, script: 'deploy\n' });
    const line = jumpLine('production');
    await writeCiJump(session(), 'production', line);
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n${server}\n${line}\n`);
    expect(mode(keys())).toBe('600');
    const read = await readCiJump(session(), 'production');
    expect(read).toMatchObject({ keyLine: line, keyLines: [line], script: null });
    expect(read.hostKeys.every((key) => hostKeyLine(key) === key)).toBe(true);
    expect((await readCi(session(), 'production')).keyLine).toBe(server);
    const rotated = jumpLine('production');
    await writeCiJump(session(), 'production', rotated);
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n${server}\n${rotated}\n`);
    await writeCiJump(session(), 'production', null);
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n${server}\n`);
    expect(existsSync(path.join(home, `.${exe}`, 'ci', 'deploy-production.sh'))).toBe(true);
  });

  it('reads a widened line as changed, never as its own, and revoke takes it away', async () => {
    const widened = jumpLine('production').replace(',command="/bin/false"', '');
    writeFileSync(keys(), `${OTHER}\n${widened}\n`);
    expect(await readCiJump(session(), 'production')).toMatchObject({ keyLine: null, keyLines: [widened] });
    await writeCiJump(session(), 'production', null);
    expect(readFileSync(keys(), 'utf8')).toBe(`${OTHER}\n`);
  });

  it('writes through no link', async () => {
    const target = path.join(root, `elsewhere-jump${n}`);
    writeFileSync(target, 'theirs\n');
    rmSync(keys());
    symlinkSync(target, keys());
    await expect(writeCiJump(session(), 'production', jumpLine('production'))).rejects.toMatchObject({
      code: 'TOOL_FAILED',
    });
    expect(readFileSync(target, 'utf8')).toBe('theirs\n');
  });
});
