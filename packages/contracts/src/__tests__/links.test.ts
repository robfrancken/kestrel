import { describe, expect, it } from 'vitest';

import {
  DEEP_LINK_MAX_LENGTH,
  DEEP_LINK_PAYLOAD_MAX_BYTES,
  HANDOFF_CATALOGUE,
  OpenRequestSchema,
  formatDeepLink,
  parseDeepLink,
  type DeepLinkProblem,
} from '../index';
import { HANDOFF_SAMPLES } from './handoff-samples';

// Suite principles and shell design §5.2: deep links. The scheme is the brand's executableName, passed in.
const scheme = 'testapp';
// Contracts are browser-safe, so the tests encode without Node's Buffer.
const bytesToBase64url = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const base64url = (text: string) => bytesToBase64url(new TextEncoder().encode(text));

function problem(run: () => unknown): DeepLinkProblem | 'none' {
  try {
    run();
    return 'none';
  } catch (error) {
    expect(error).toMatchObject({ code: 'INVALID_INPUT' });
    return (error as { data: { reason: DeepLinkProblem } }).data.reason;
  }
}
const parseProblem = (url: string) => problem(() => parseDeepLink(url, scheme));

describe('deep links round-trip (§5.2)', () => {
  it('for every command on the allowlist', () => {
    const linked = Object.values(HANDOFF_CATALOGUE).filter((spec) => spec.link);
    expect(linked.length).toBeGreaterThan(10);
    for (const spec of linked) {
      const payload = HANDOFF_SAMPLES[spec.commandId];
      const url = formatDeepLink(
        { commandId: spec.commandId, project: 'shop', env: 'staging', payload },
        scheme,
      );
      const [applet, command] = spec.commandId.split('.');
      expect(url.startsWith(`${scheme}://${applet}/${command}?project=shop&env=staging`), url).toBe(true);
      expect(parseDeepLink(url, scheme)).toEqual({
        commandId: spec.commandId,
        spec,
        project: 'shop',
        env: 'staging',
        payload,
      });
    }
  });

  it('writes p only for a non-empty payload, and reads a missing p as {}', () => {
    const url = formatDeepLink({ commandId: 'database.openConnection', payload: {} }, scheme);
    expect(url).toBe(`${scheme}://database/openConnection`);
    expect(parseDeepLink(url, scheme)).toMatchObject({ project: null, env: null, payload: {} });
    expect(
      formatDeepLink({ commandId: 'deploy.openFailedDeploy', payload: { deployId: 'd1' } }, scheme),
    ).toBe(`${scheme}://deploy/openFailedDeploy?p=${base64url('{"deployId":"d1"}')}`);
  });

  it('URL-encodes a project name with spaces and other characters', () => {
    for (const project of ['my shop', 'shop & co', 'café/ü?#=+']) {
      const url = formatDeepLink({ commandId: 'database.openConnection', project, payload: {} }, scheme);
      expect(url).not.toContain(' ');
      expect(parseDeepLink(url, scheme).project).toBe(project);
    }
    expect(parseDeepLink(`${scheme}://database/openConnection?project=my+shop`, scheme).project).toBe(
      'my shop',
    );
  });

  it('compares the scheme case-insensitively', () => {
    expect(parseDeepLink('TestApp://database/openConnection', scheme).commandId).toBe(
      'database.openConnection',
    );
  });

  it('accepts a payload of exactly 32 KB and refuses one byte more', () => {
    // {"code":"…"} is 11 bytes plus the code.
    const payload = (bytes: number) => ({ code: 'a'.repeat(bytes - 11) });
    expect(JSON.stringify(payload(DEEP_LINK_PAYLOAD_MAX_BYTES))).toHaveLength(32 * 1024);
    const url = formatDeepLink({ commandId: 'code.newScratchpad', payload: payload(32 * 1024) }, scheme);
    expect(parseDeepLink(url, scheme).payload).toEqual(payload(32 * 1024));
    expect(
      problem(() =>
        formatDeepLink({ commandId: 'code.newScratchpad', payload: payload(32 * 1024 + 1) }, scheme),
      ),
    ).toBe('payloadTooLarge');
    const tooBig = base64url(JSON.stringify(payload(32 * 1024 + 1)));
    expect(parseProblem(`${scheme}://code/newScratchpad?p=${tooBig}`)).toBe('payloadTooLarge');
    // Bytes, not characters: 'é' is two bytes in UTF-8.
    const accents = base64url(JSON.stringify({ code: 'é'.repeat(16 * 1024) }));
    expect(parseProblem(`${scheme}://code/newScratchpad?p=${accents}`)).toBe('payloadTooLarge');
  });
});

describe('deep links are strict (§5.2)', () => {
  const p = (value: unknown) => base64url(JSON.stringify(value));

  it.each<[string, DeepLinkProblem]>([
    ['other://database/openConnection', 'scheme'],
    ['testappx://database/openConnection', 'scheme'],
    ['database/openConnection', 'scheme'],
    ['', 'scheme'],
    [`${scheme}:database/openConnection`, 'scheme'],
    [`${scheme}://database`, 'shape'],
    [`${scheme}://database/`, 'shape'],
    [`${scheme}://database/openConnection/extra`, 'shape'],
    [`${scheme}://database/openConnection#frag`, 'shape'],
    [`${scheme}://user@database/openConnection`, 'shape'],
    [`${scheme}://database:80/openConnection`, 'shape'],
    [`${scheme}://Database/openConnection`, 'shape'],
    [`${scheme}://database/open-connection`, 'shape'],
    [`${scheme}://database/openConnection?x=1`, 'shape'],
    [`${scheme}://database/openConnection?project=a&project=b`, 'shape'],
    [`${scheme}://database/openConnection?project=`, 'shape'],
    [`${scheme}://database/openConnection?project=shop&env=Prod`, 'shape'],
    [`${scheme}://database/openConnection?env=production`, 'shape'],
    [`${scheme}://database/nope`, 'notAllowed'],
    [`${scheme}://shell/openInEditor?p=${p({ path: '/etc/passwd' })}`, 'notAllowed'],
    [`${scheme}://sites/openProject?p=${p({ rootPath: '/' })}`, 'notAllowed'],
    [`${scheme}://database/constructor`, 'notAllowed'],
    [`${scheme}://code/newScratchpad?p=not*base64`, 'payloadEncoding'],
    [`${scheme}://code/newScratchpad?p=e30=`, 'payloadEncoding'],
    [`${scheme}://code/newScratchpad?p=a`, 'payloadEncoding'],
    [`${scheme}://code/newScratchpad?p=${base64url('not json')}`, 'payloadEncoding'],
    [`${scheme}://code/newScratchpad?p=`, 'payloadEncoding'],
    [`${scheme}://code/newScratchpad?p=${bytesToBase64url(new Uint8Array([0xff, 0xfe]))}`, 'payloadEncoding'],
    [`${scheme}://code/newScratchpad?p=${p({ code: 'x', extra: 1 })}`, 'payloadInvalid'],
    [`${scheme}://code/newScratchpad?p=${p({ level: 'yolo' })}`, 'payloadInvalid'],
    [`${scheme}://code/newScratchpad?p=${p([1])}`, 'payloadInvalid'],
    [`${scheme}://shell/openTimeline?p=${p({ filter: { projectId: 'p1' } })}`, 'payloadInvalid'],
    [`${scheme}://database/openSqlWithPlan`, 'payloadInvalid'],
  ])('refuses %s (%s)', (url, reason) => {
    expect(parseProblem(url)).toBe(reason);
  });

  it('refuses a link over 64 KB before reading it', () => {
    expect(
      parseProblem(`${scheme}://database/openConnection?project=${'a'.repeat(DEEP_LINK_MAX_LENGTH)}`),
    ).toBe('tooLong');
  });

  it('never repeats the payload in its message', () => {
    try {
      parseDeepLink(
        `${scheme}://code/newScratchpad?p=${p({ code: 'SECRET-ish', extra: 'SECRET-ish' })}`,
        scheme,
      );
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain('SECRET-ish');
      expect(String((error as Error).message)).not.toContain('SECRET-ish');
    }
  });

  it('throws nothing but INVALID_INPUT for arbitrary input', () => {
    const inputs = [
      `${scheme}://`,
      `${scheme}:///`,
      `${scheme}://%41/b`,
      `${scheme}://a/b?%zz=1`,
      `${scheme}://a/b?p=%zz`,
      `${scheme}://code/newScratchpad?p=${'_'.repeat(5)}`,
      `${scheme}://code/newScratchpad?p=${base64url('{"__proto__":{"x":1}}')}`,
      `${scheme}://code/newScratchpad?p=${base64url('null')}`,
      '\u0000',
    ];
    for (const url of inputs) expect(parseProblem(url), url).not.toBe('none');
  });
});

describe('formatDeepLink (§5.2)', () => {
  it('refuses a command that is not on the allowlist or not in the catalogue', () => {
    expect(
      problem(() => formatDeepLink({ commandId: 'shell.openInEditor', payload: { path: 'a' } }, scheme)),
    ).toBe('notAllowed');
    expect(problem(() => formatDeepLink({ commandId: 'database.nope', payload: {} }, scheme))).toBe(
      'notAllowed',
    );
  });

  it('refuses a payload that does not fit, an environment key that is malformed or without a Project', () => {
    expect(
      problem(() =>
        formatDeepLink({ commandId: 'deploy.openFailedDeploy', payload: { deployId: 1 } }, scheme),
      ),
    ).toBe('payloadInvalid');
    expect(
      problem(() =>
        formatDeepLink(
          { commandId: 'database.openConnection', project: 'shop', env: 'Prod', payload: {} },
          scheme,
        ),
      ),
    ).toBe('shape');
    expect(
      problem(() =>
        formatDeepLink({ commandId: 'database.openConnection', env: 'staging', payload: {} }, scheme),
      ),
    ).toBe('shape');
    expect(
      problem(() =>
        formatDeepLink({ commandId: 'database.openConnection', project: '', payload: {} }, scheme),
      ),
    ).toBe('shape');
  });

  it('refuses a link that would be over 64 KB', () => {
    expect(
      problem(() =>
        formatDeepLink(
          { commandId: 'database.openConnection', project: 'a'.repeat(DEEP_LINK_MAX_LENGTH), payload: {} },
          scheme,
        ),
      ),
    ).toBe('tooLong');
  });
});

// UI clarity audit 2, item 28: where a link came from. Only the main process sets `source`; the renderer reads it.
describe('OpenRequestSchema source', () => {
  it('accepts a url request with no source, or an external or notification one', () => {
    for (const source of [undefined, 'external', 'notification'] as const) {
      const request = { kind: 'url', url: `${scheme}://shell/x`, ...(source && { source }) };
      expect(OpenRequestSchema.parse(request)).toEqual(request);
    }
  });

  it('rejects any other source', () => {
    for (const source of ['browser', 'Notification', '', 1, null])
      expect(OpenRequestSchema.safeParse({ kind: 'url', url: `${scheme}://shell/x`, source }).success).toBe(
        false,
      );
  });

  it('drops a source on a file request, which never comes from a notification', () => {
    expect(OpenRequestSchema.parse({ kind: 'file', path: '/tmp/q.sql', source: 'notification' })).toEqual({
      kind: 'file',
      path: '/tmp/q.sql',
    });
  });
});
