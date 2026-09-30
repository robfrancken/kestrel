import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { appEnvironment } from '../app-env.mjs';
import { placeholderMessage } from '../placeholder.mjs';

const placeholderScript = fileURLToPath(new URL('../placeholder.mjs', import.meta.url));
const appEnvScript = fileURLToPath(new URL('../app-env.mjs', import.meta.url));

describe('placeholder command', () => {
  it('names the owning work package', () => {
    expect(placeholderMessage('ui:check', '0.3')).toBe('ui:check: not implemented yet (WP 0.3)');
  });

  it('prints the message and exits successfully', () => {
    const output = execFileSync(process.execPath, [placeholderScript, 'ui:check', '0.3'], {
      encoding: 'utf8',
    });
    expect(output.trim()).toBe('ui:check: not implemented yet (WP 0.3)');
  });

  it('fails with usage help when arguments are missing', () => {
    expect(() =>
      execFileSync(process.execPath, [placeholderScript], { encoding: 'utf8', stdio: 'pipe' }),
    ).toThrow(/Usage/);
  });
});

describe('app-env', () => {
  it('removes ELECTRON_RUN_AS_NODE and keeps everything else', () => {
    const env = { ELECTRON_RUN_AS_NODE: '1', PATH: '/bin', FREETABLE_DATA_DIR: '/tmp/x' };
    expect(appEnvironment(env)).toEqual({ PATH: '/bin', FREETABLE_DATA_DIR: '/tmp/x' });
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('runs the command without ELECTRON_RUN_AS_NODE', () => {
    const output = execFileSync(
      process.execPath,
      [
        appEnvScript,
        process.execPath,
        '-e',
        'process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE))',
      ],
      { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
    );
    expect(output).toBe('undefined');
  });
});
