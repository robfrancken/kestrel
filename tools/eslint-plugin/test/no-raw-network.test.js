import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import rule, { ALLOWED_NAMED, ALLOWED_PATHS } from '../src/rules/no-raw-network.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ROOT = '/repo';
const at = (/** @type {string} */ file) => `${ROOT}/${file}`;
const TS = at('packages/core/src/thing.ts');

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 'latest',
    sourceType: 'module',
    globals: {
      fetch: 'readonly',
      WebSocket: 'readonly',
      EventSource: 'readonly',
      XMLHttpRequest: 'readonly',
    },
  },
  settings: { suite: { rootDir: ROOT } },
});

const banned = ['net', 'tls', 'http', 'https', 'http2', 'dgram', 'undici'];

ruleTester.run('no-raw-network', rule, {
  valid: [
    { code: "import type { Socket } from 'node:net';", filename: TS },
    { code: "import type net from 'node:net';", filename: TS },
    { code: "import { type Socket } from 'node:net';", filename: TS },
    { code: "export type { Socket } from 'node:net';", filename: TS },
    { code: "import { checkServerIdentity } from 'node:tls';", filename: TS },
    { code: "import { checkServerIdentity, type TLSSocket } from 'tls';", filename: TS },
    { code: "import { isIP, isIPv4, isIPv6 } from 'node:net';", filename: TS },
    { code: "import { readFile } from 'node:fs/promises';", filename: TS },
    { code: "import { app, BrowserWindow } from 'electron';", filename: TS },
    { code: "import { createEgressGate } from '@suite/egress';", filename: TS },
    { code: "const netmask = require('netmask');", filename: TS },
    { code: 'function fetch(url: string) { return url; }\nfetch("x");', filename: TS },
    { code: 'const run = (fetch: () => void) => fetch();', filename: TS },
    { code: 'const page = { fetch() {} };\npage.fetch();', filename: TS },
    { code: 'let socket: WebSocket | null = null;', filename: TS },
    { code: 'gate.fetch(url, {}, purpose);', filename: TS },
    { code: "import net from 'node:net';\nnet.connect(1);", filename: at('packages/egress/src/gate.ts') },
    { code: 'await fetch("https://example.com");', filename: at('packages/egress/src/fetch.ts') },
    {
      code: "import { Socket } from 'node:net';",
      filename: at('packages/driver-api/src/conformance/socket-factory-group.ts'),
    },
    { code: "import net from 'node:net';", filename: '/elsewhere/outside-the-repo.ts' },
  ],
  invalid: [
    ...banned.flatMap((name) => [
      { code: `import x from '${name}';`, filename: TS, errors: [{ messageId: 'raw' }] },
      // Node's own modules also go by node:<name>; undici is a package.
      {
        code: `import * as x from '${name === 'undici' ? name : `node:${name}`}';`,
        filename: TS,
        errors: [{ messageId: 'raw' }],
      },
    ]),
    { code: "import { connect } from 'node:net';", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "import { isIP, connect } from 'node:net';", filename: TS, errors: [{ messageId: 'raw' }] },
    {
      code: "import { connect, type TLSSocket } from 'node:tls';",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    { code: "import { checkServerIdentity } from 'node:net';", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "import 'node:http';", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "import { request } from 'undici/lib/api';", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "export { request } from 'node:https';", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "export * from 'node:dgram';", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "const net = require('node:net');", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "const http = await import('http');", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'const tls = await import(`node:tls`);', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "import net = require('node:net');", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "import { net } from 'electron';", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "import { app, net as n } from 'electron';", filename: TS, errors: [{ messageId: 'raw' }] },
    {
      code: "import * as electron from 'electron';\nelectron.net.request('x');",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    {
      code: "import electron from 'electron';\nelectron.net.request('x');",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    { code: 'await fetch("https://example.com");', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'const f = fetch;', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'new WebSocket("wss://example.com");', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'new EventSource("/events");', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'new XMLHttpRequest();', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'globalThis.fetch("x");', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'window.fetch("x");', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: "self['WebSocket'];", filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'navigator.sendBeacon("/x", "y");', filename: TS, errors: [{ messageId: 'raw' }] },
    { code: 'window.navigator.sendBeacon("/x", "y");', filename: TS, errors: [{ messageId: 'raw' }] },
    {
      code: 'await fetch("x");',
      filename: at('apps/desktop/src/main/thing.ts'),
      errors: [{ messageId: 'raw', data: { what: 'global fetch' } }],
    },
    {
      code: "import net from 'node:net';",
      filename: at('packages/driver-api/src/types.ts'),
      errors: [{ messageId: 'raw', data: { what: "a value import of 'node:net'" } }],
    },
  ],
});

describe('the allow-lists', () => {
  it('give a reason for every entry', () => {
    for (const reasons of [ALLOWED_PATHS, ...Object.values(ALLOWED_NAMED)]) {
      for (const reason of Object.values(reasons)) expect(reason.length).toBeGreaterThan(10);
    }
  });

  it('allow only pure helpers by name', () => {
    expect(Object.keys(ALLOWED_NAMED).sort()).toEqual(['net', 'tls']);
    expect(Object.keys(ALLOWED_NAMED['net'] ?? {}).sort()).toEqual(['isIP', 'isIPv4', 'isIPv6']);
    expect(Object.keys(ALLOWED_NAMED['tls'] ?? {})).toEqual(['checkServerIdentity']);
  });
});
