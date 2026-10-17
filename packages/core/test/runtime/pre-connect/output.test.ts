import { describe, expect, it } from 'vitest';

import { isSuiteError, type SuiteError } from '@suite/contracts';

import { outputSecrets, parseOutput } from '#core/runtime/pre-connect/output';

// Database 1.x §7.1 "Use output", §7.4 rows 8–9: reading a pre-connect command's output, never echoing it.

const CANARY = 'canary-7f3a9c';

function thrown(run: () => unknown): SuiteError {
  try {
    run();
  } catch (error) {
    if (isSuiteError(error)) return error;
    throw error;
  }
  throw new Error('expected a SuiteError');
}

/** A TOOL_FAILED with the pre-connect phase that mentions `CANARY` nowhere. */
function expectSilentFailure(error: SuiteError): void {
  expect(error.code).toBe('TOOL_FAILED');
  expect(error.data).toMatchObject({ phase: 'preConnect' });
  expect(error.message).not.toContain(CANARY);
  expect(error.detail ?? '').not.toContain(CANARY);
  expect(error.hint ?? '').not.toContain(CANARY);
  expect(JSON.stringify(error)).not.toContain(CANARY);
}

describe('parseOutput: as the password', () => {
  it('takes the first line without its CRLF or LF ending', () => {
    expect(parseOutput(`${CANARY}\r\nsecond`, 'password')).toEqual({ password: CANARY, user: null });
    expect(parseOutput(`${CANARY}\nsecond\n`, 'password')).toEqual({ password: CANARY, user: null });
  });

  it('takes output without a line ending as it is', () => {
    expect(parseOutput(' token with spaces ', 'password')).toEqual({
      password: ' token with spaces ',
      user: null,
    });
  });

  it('fails on empty output', () => {
    const error = thrown(() => parseOutput('', 'password'));
    expectSilentFailure(error);
    expect(error.message).toBe('The pre-connect command printed nothing');
  });

  it('fails on an empty first line without echoing the rest', () => {
    for (const stdout of [`\n${CANARY}`, `\r\n${CANARY}\n`]) {
      const error = thrown(() => parseOutput(stdout, 'password'));
      expectSilentFailure(error);
      expect(error.message).toBe("The pre-connect command's first line is empty");
    }
  });
});

describe('parseOutput: as user and password', () => {
  it('reads password and user at the top level', () => {
    const stdout = JSON.stringify({ password: CANARY, user: 'ada' });
    expect(parseOutput(stdout, 'credentials')).toEqual({ password: CANARY, user: 'ada' });
  });

  it("reads Vault's -format=json shape under data, with username", () => {
    const stdout = JSON.stringify(
      {
        request_id: 'b5f4',
        lease_id: 'database/creds/readonly/x1',
        renewable: true,
        lease_duration: 3600,
        data: { password: CANARY, username: 'v-token-readonly-x1' },
        warnings: null,
      },
      null,
      2,
    );
    expect(parseOutput(`${stdout}\n`, 'credentials')).toEqual({
      password: CANARY,
      user: 'v-token-readonly-x1',
    });
  });

  it('prefers user to username, and falls back to username when user is empty', () => {
    expect(parseOutput('{"password":"p","user":"a","username":"b"}', 'credentials').user).toBe('a');
    expect(parseOutput('{"password":"p","username":"b"}', 'credentials').user).toBe('b');
    expect(parseOutput('{"password":"p","user":"","username":"b"}', 'credentials').user).toBe('b');
  });

  it('gives no user when the output has none', () => {
    expect(parseOutput('{"password":"p"}', 'credentials')).toEqual({ password: 'p', user: null });
  });

  it('reads a null user or username as none', () => {
    expect(parseOutput('{"password":"p","user":null}', 'credentials')).toEqual({ password: 'p', user: null });
    expect(parseOutput('{"password":"p","user":null,"username":"b"}', 'credentials').user).toBe('b');
    expect(parseOutput('{"data":{"password":"p","username":null}}', 'credentials')).toEqual({
      password: 'p',
      user: null,
    });
  });

  it('fails on empty or blank output', () => {
    for (const stdout of ['', ' \r\n\t']) {
      const error = thrown(() => parseOutput(stdout, 'credentials'));
      expectSilentFailure(error);
      expect(error.message).toBe('The pre-connect command printed nothing');
    }
  });

  it('fails on invalid JSON without echoing it', () => {
    for (const stdout of [CANARY, `{"password": "${CANARY}"`, `{password: '${CANARY}'}`]) {
      const error = thrown(() => parseOutput(stdout, 'credentials'));
      expectSilentFailure(error);
      expect(error.message).toBe("The pre-connect command's output isn't JSON with a password");
    }
  });

  it('fails on JSON without a non-empty string password, without echoing it', () => {
    const shapes = [
      { password: 4815162342, user: CANARY },
      { password: [CANARY] },
      { password: { value: CANARY } },
      { password: '', user: CANARY },
      { user: CANARY },
      { data: { password: null, username: CANARY } },
      [CANARY],
      CANARY,
      null,
    ];
    for (const shape of shapes) {
      const error = thrown(() => parseOutput(JSON.stringify(shape), 'credentials'));
      expectSilentFailure(error);
      expect(JSON.stringify(error)).not.toContain('4815162342');
      expect(error.message).toBe("The pre-connect command's output isn't JSON with a password");
    }
  });

  it("fails on a user that isn't a string, without echoing it", () => {
    const error = thrown(() =>
      parseOutput(JSON.stringify({ password: CANARY, user: { name: CANARY } }), 'credentials'),
    );
    expectSilentFailure(error);
  });
});

describe('parseOutput: not at all', () => {
  it('reads nothing, whatever was printed', () => {
    expect(parseOutput('', 'none')).toEqual({ password: null, user: null });
    expect(parseOutput(`${CANARY}\n{not json`, 'none')).toEqual({ password: null, user: null });
  });
});

describe('outputSecrets', () => {
  it('lists every non-empty line, as printed and trimmed', () => {
    expect(outputSecrets('  tok-1  \r\n\n tok-2\n')).toEqual(
      expect.arrayContaining(['  tok-1  ', 'tok-1', ' tok-2', 'tok-2']),
    );
    expect(outputSecrets('a\n\n')).not.toContain('');
  });

  it('adds the credentials a JSON output carries, unescaped', () => {
    const stdout = JSON.stringify({ data: { password: 'p"\\q', username: 'v-user' } }, null, 2);
    expect(outputSecrets(stdout)).toEqual(expect.arrayContaining(['p"\\q', 'v-user']));
  });

  it('is empty for empty output', () => {
    expect(outputSecrets('')).toEqual([]);
  });
});
