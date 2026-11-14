import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { brand } from '@suite/brand';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The monitor watcher's read (monitor applet design §4.10; WP 16.20): monitor.sh's mon_watcher, run here with this
// machine's bash over files in a temporary folder and stand-ins for `id`, `getent` and `runuser`. Each managed file
// comes back as its header's hash and its body's, so the core tells a hand edit from a file as {applet.deploy} wrote
// it; the watcher's state is read as the monitor login on a root login.

const LIBRARY = readFileSync(
  fileURLToPath(new URL('../../src/applets/monitor/remote/monitor.sh', import.meta.url)),
  'utf8',
);
const MARKER = '0123456789abcdef0123456789abcdef';
const exe = brand.executableName;
const USER = `${exe}-monitor`;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const header = (body: string) => `# ${exe}-managed v1 sha256:${sha(body)} · do not edit\n`;

describe.runIf(process.platform !== 'win32')('the watcher read on the Server', () => {
  let dir = '';
  const at = (...parts: string[]) => path.join(dir, ...parts);
  const stub = (name: string, body: string) => {
    writeFileSync(at('bin', name), `#!/bin/sh\n${body}\n`);
    chmodSync(at('bin', name), 0o755);
  };

  function read(uid = '1000', since = 1_799_999_000) {
    stub('id', `echo ${uid}`);
    const files = ['script.sh', 'watch.conf', 'watch.service', 'watch.timer'].map((name) => at(name));
    const run = spawnSync('bash', ['-s'], {
      input: [
        `MON_MARKER=${MARKER}`,
        'MON_TIMEOUT=10',
        `MON_W_USER=${USER}`,
        `MON_W_FILES=(${files.map((file) => `'${file}'`).join(' ')})`,
        `MON_W_CONF='${at('watch.conf')}'`,
        `MON_W_STATE='${at('state')}'`,
        `MON_W_SINCE=${since}`,
        `MON_W_SENDMAIL='${at('sbin', 'sendmail')}'`,
        `MON_W_POSTDROP='${at('sbin', 'postdrop')}'`,
        LIBRARY,
        'mon_watcher',
      ].join('\n'),
      env: { PATH: `${at('bin')}:/usr/bin:/bin:/sbin`, LOG: at('runuser.log') },
      encoding: 'utf8',
    });
    return run.stdout
      .split('\n')
      .filter((line) => line.startsWith(`\u001e${MARKER}\u001f`))
      .map((line) => line.slice(MARKER.length + 2).split('\u001f'));
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-watcher-read-'));
    mkdirSync(at('bin'));
    mkdirSync(at('state'));
    stub(
      'getent',
      `[ "$2" = -- ] && [ "$3" = ${USER} ] && echo "${USER}:x:998:998::/var/lib/${USER}:/bin/bash"`,
    );
    stub('runuser', 'echo "$*" >>"$LOG"; shift 3; exec "$@"');
    const script = '#!/bin/bash\necho checks\n';
    writeFileSync(at('script.sh'), `#!/bin/bash\n${header(script)}${script.slice('#!/bin/bash\n'.length)}`);
    const conf = 'version\t1\nperhour\t6\n';
    writeFileSync(at('watch.conf'), `${header(conf)}${conf}`);
    writeFileSync(at('watch.service'), `${header('[Unit]\n')}[Unit]\nhand edit\n`);
    writeFileSync(at('state', 'last-run'), '1800000000\n');
    writeFileSync(at('state', 'alerts.tsv'), 'kernel\t\tmedium\tfiring\t1\t\t\t1\t0\t1\tReboot needed\n');
    writeFileSync(
      at('state', 'samples.tsv'),
      '1799998000\tload.1\t\t0.1\n1799999500\tload.1\t\t0.2\n1800000000\tdisk.used\t/\t40\n',
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('gives each file’s header hash and body hash, its config, its state, and the samples after `since`', () => {
    const frames = read();
    const files = frames
      .filter(([key]) => key === 'w.file')
      .map(([, file, ...rest]) => [path.basename(file!), ...rest]);
    const script = '#!/bin/bash\necho checks\n';
    expect(files).toEqual([
      ['script.sh', sha(script), sha(script)],
      ['watch.conf', sha('version\t1\nperhour\t6\n'), sha('version\t1\nperhour\t6\n')],
      ['watch.service', sha('[Unit]\n'), sha('[Unit]\nhand edit\n')],
      ['watch.timer', 'absent'],
    ]);
    expect(frames).toContainEqual(['w.user', '1']);
    expect(frames).toContainEqual(['wconf', 'perhour\t6']);
    expect(frames).toContainEqual(['w.last', '1800000000']);
    expect(frames).toContainEqual(['walert', 'kernel\t\tmedium\tfiring\t1\t\t\t1\t0\t1\tReboot needed']);
    expect(frames.filter(([key]) => key === 'wsample').map(([, line]) => line)).toEqual([
      '1799999500\tload.1\t\t0.2',
      '1800000000\tdisk.used\t/\t40',
    ]);
    expect(() => readFileSync(at('runuser.log'), 'utf8')).toThrow();
  });

  it('reads the watcher’s state as the monitor login on a root login, and calls a link foreign', () => {
    symlinkSync(at('watch.conf'), at('watch.timer'));
    const frames = read('0');
    expect(readFileSync(at('runuser.log'), 'utf8')).toContain(`-u ${USER} --`);
    expect(frames).toContainEqual(['w.file', at('watch.timer'), 'foreign']);
  });

  it('tells a sendmail that delivers without privileges from one that needs them (setuid, setgid, Postfix’s postdrop)', () => {
    const sendmail = (frames: string[][]) =>
      frames.flatMap(([key = '']) => (key.startsWith('w.sendmail') ? [key] : []));
    expect(sendmail(read())).toEqual([]);
    mkdirSync(at('sbin'));
    // msmtp-mta's: a plain program.
    writeFileSync(at('msmtp'), '#!/bin/sh\n');
    chmodSync(at('msmtp'), 0o755);
    symlinkSync(at('msmtp'), at('sbin', 'sendmail'));
    expect(sendmail(read())).toEqual(['w.sendmail']);
    // Postfix's: its own sendmail is plain, but it hands mail to the setgid postdrop.
    writeFileSync(at('sbin', 'postdrop'), '#!/bin/sh\n');
    chmodSync(at('sbin', 'postdrop'), 0o2755);
    expect(sendmail(read())).toEqual(['w.sendmail', 'w.sendmail.privileged']);
    rmSync(at('sbin', 'postdrop'));
    // Exim's: the link leads to a setuid program.
    chmodSync(at('msmtp'), 0o4755);
    expect(sendmail(read())).toEqual(['w.sendmail', 'w.sendmail.privileged']);
  });
});
