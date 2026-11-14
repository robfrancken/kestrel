import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  ENV_AWK,
  HARDENING_APPS_HEADER,
  HARDENING_HEADER,
  hardeningAppsScript,
  hardeningScript,
  type HardeningPlan,
} from '#core/applets/monitor/remote/hardening';

// Monitor applet design §4.8 (WP 16.13): the hardening read's two scripts parse as bash (the system's bash, 3.2 on
// macOS, parses what the Servers' 5.x runs) and insert only their marker, fixed paths and the plan's checked values,
// quoted; the `.env` awk, run here by this machine's awk, prints two facts and never a value (DEPLOY-14, decision 5).

const MARKER = '0123456789abcdef0123456789abcdef';
const CERT = '/etc/letsencrypt/live/shop.example.com/fullchain.pem';
const parses = (script: string): boolean => spawnSync('bash', ['-n'], { input: script }).status === 0;

describe('the hardening read’s scripts', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'suite-hardening-'));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('is bash that inserts only its marker, fixed paths and the plan’s values, each quoted', () => {
    for (const root of ['sudo', 'root', null] as const) {
      const script = hardeningScript(MARKER, root);
      expect(script.startsWith(`${HARDENING_HEADER}\n`)).toBe(true);
      expect(parses(script)).toBe(true);
    }
    const plan: HardeningPlan = {
      envs: ["/var/www/it's/.env"],
      roots: [{ root: '/var/www/shop/current/public', name: 'shop.example.com', tls: true }],
      certificates: [{ path: CERT, root: true }],
    };
    const script = hardeningAppsScript(MARKER, 'sudo', plan);
    expect(script.startsWith(`${HARDENING_APPS_HEADER}\n`)).toBe(true);
    expect(parses(script)).toBe(true);
    expect(script).toContain("E=('/var/www/it'\\''s/.env')");
    expect(script).toContain(`C=('${CERT}' 'root')`);
    expect(parses(hardeningAppsScript(MARKER, null, { envs: [], roots: [], certificates: [] }))).toBe(true);
  });

  it('reads APP_ENV and APP_DEBUG on the server, and prints nothing else of the .env', () => {
    const facts = (text: string): string => {
      const file = path.join(work, '.env');
      writeFileSync(file, text);
      return spawnSync('awk', [ENV_AWK, file], { encoding: 'utf8' }).stdout;
    };
    const secrets = 'APP_KEY=base64:c2VjcmV0\nDB_PASSWORD=hunter2\nMAIL_PASSWORD="p4ss # not a comment"\n';
    expect(facts(`APP_NAME=Shop\nAPP_ENV=production\n${secrets}APP_DEBUG=true\n`)).toBe('production true\n');
    expect(facts('APP_ENV="staging" # the box\nAPP_DEBUG=false\n')).toBe('staging false\n');
    // Another value is never printed, only that it is another.
    expect(facts(`export APP_ENV=hunter2\n${secrets}APP_DEBUG=(true)\r\n`)).toBe('other true\n');
    expect(facts('APP_DEBUG=1\n')).toBe('none true\n');
    // The first assignment counts, as phpdotenv reads it; comments and look-alikes don't.
    expect(facts('APP_ENV=local\nAPP_ENV=production\n# APP_DEBUG=true\nAPP_DEBUGGER=true\n')).toBe(
      'local false\n',
    );
  });
});
