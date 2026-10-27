import v8 from 'node:v8';
import vm from 'node:vm';

import type { Debugger, NativeImage } from 'electron';
import { describe, expect, it } from 'vitest';

import { EVIDENCE_MAX_BYTES, EvidenceDataSchema, MainCaptureSchema } from '@suite/contracts';

import { createSiteCapture, fitPng } from '../src/main/review-capture';
import { FakeDebugger, FakeImage } from './review-fakes';

// What the review window captures (review Phase 3 plan §3.1.6, review focus 1): the console and the network from the
// DevTools Protocol in main, never a script in the page. Each buffer keeps at most 2,000 entries, each field cut as it
// arrives, and counts what fell out; no body, cookie or header but `content-type` and the router's request id is read.
// Object arguments are written as JSON, so the core's redactor sees `"password": "…"` (security review of #365).

async function attached() {
  const debuggee = new FakeDebugger();
  const capture = createSiteCapture(debuggee as unknown as Debugger, {
    now: () => Date.UTC(2026, 9, 28, 12),
  });
  await capture.attach();
  return { debuggee, capture };
}

const stringArg = (value: string) => ({ type: 'string', value });
/** The router's X-Request-Id: `r_` and a UUIDv7 without dashes. */
const ROUTER_ID = 'r_019a2b3c4d5e7f018a0123456789abcd';
const at = Date.UTC(2026, 9, 28, 12, 0, 1);

describe('attaching', () => {
  it('enables only Runtime, Log and Network, without post data, once', async () => {
    const { debuggee, capture } = await attached();
    await capture.attach();
    expect(debuggee.version).toBe('1.3');
    expect(debuggee.commands).toEqual([
      { method: 'Runtime.enable', params: undefined },
      { method: 'Log.enable', params: undefined },
      {
        method: 'Network.enable',
        params: { maxPostDataSize: 0, maxTotalBufferSize: 0, maxResourceBufferSize: 0 },
      },
    ]);
  });

  it('attaches again after the debugger was detached', async () => {
    const { debuggee, capture } = await attached();
    debuggee.detach();
    debuggee.emit('detach', {}, 'target closed');
    await capture.attach();
    expect(debuggee.commands.filter(({ method }) => method === 'Runtime.enable')).toHaveLength(2);
  });
});

describe('the console', () => {
  it('maps console calls, exceptions and the browser’s own errors', async () => {
    const { debuggee, capture } = await attached();
    debuggee.event('Runtime.consoleAPICalled', {
      type: 'warning',
      args: [stringArg('low stock:'), { type: 'number', value: 3 }],
      timestamp: at,
      stackTrace: { callFrames: [{ url: 'https://shop.test/app.js', lineNumber: 41, columnNumber: 2 }] },
    });
    debuggee.event('Runtime.consoleAPICalled', { type: 'assert', args: [stringArg('nope')], timestamp: at });
    debuggee.event('Runtime.consoleAPICalled', {
      type: 'log',
      args: [
        { type: 'undefined' },
        { type: 'object', subtype: 'null', value: null },
        { type: 'number', unserializableValue: 'NaN' },
      ],
      timestamp: at,
    });
    debuggee.event('Runtime.exceptionThrown', {
      timestamp: at,
      exceptionDetails: {
        text: 'Uncaught',
        lineNumber: 9,
        exception: {
          type: 'object',
          subtype: 'error',
          description: 'TypeError: x is undefined\n    at f (app.js:10:3)',
        },
        stackTrace: { callFrames: [{ url: 'https://shop.test/app.js', lineNumber: 9 }] },
      },
    });
    debuggee.event('Log.entryAdded', {
      entry: {
        source: 'security',
        level: 'error',
        text: 'Refused to load the script',
        url: 'https://shop.test/',
        lineNumber: 0,
        timestamp: at,
      },
    });
    debuggee.event('Log.entryAdded', {
      entry: { source: 'other', level: 'verbose', text: 'noise', timestamp: at },
    });
    expect(capture.take().console).toEqual([
      {
        level: 'warn',
        text: 'low stock: 3',
        source: { url: 'https://shop.test/app.js', line: 42 },
        at: new Date(at).toISOString(),
      },
      { level: 'error', text: 'nope', source: null, at: new Date(at).toISOString() },
      { level: 'log', text: 'undefined null NaN', source: null, at: new Date(at).toISOString() },
      {
        level: 'error',
        text: 'TypeError: x is undefined',
        source: { url: 'https://shop.test/app.js', line: 10 },
        at: new Date(at).toISOString(),
      },
      {
        level: 'error',
        text: 'Refused to load the script',
        source: { url: 'https://shop.test/', line: 1 },
        at: new Date(at).toISOString(),
      },
      { level: 'debug', text: 'noise', source: null, at: new Date(at).toISOString() },
    ]);
  });

  it('writes object and array arguments as JSON, so a secret-named key stays visible to the redactor', async () => {
    const { debuggee, capture } = await attached();
    debuggee.event('Runtime.consoleAPICalled', {
      type: 'log',
      timestamp: at,
      args: [
        stringArg('login'),
        {
          type: 'object',
          description: 'Object',
          preview: {
            type: 'object',
            overflow: true,
            properties: [
              { name: 'password', type: 'string', value: 'hunter2' },
              { name: 'tries', type: 'number', value: '3' },
              { name: 'ok', type: 'boolean', value: 'false' },
              {
                name: 'user',
                type: 'object',
                value: 'Object',
                valuePreview: {
                  type: 'object',
                  overflow: false,
                  properties: [{ name: 'token', type: 'string', value: 'abc"def' }],
                },
              },
              { name: 'fn', type: 'function', value: '' },
            ],
          },
        },
        {
          type: 'object',
          subtype: 'array',
          description: 'Array(2)',
          preview: {
            type: 'object',
            subtype: 'array',
            overflow: false,
            properties: [
              { name: '0', type: 'number', value: '1' },
              { name: '1', type: 'string', value: 'two' },
            ],
          },
        },
      ],
    });
    expect(capture.take().console[0]?.text).toBe(
      'login {"password": "hunter2", "tries": 3, "ok": false, "user": {"token": "abc\\"def"}, "fn": "function", …} [1, "two"]',
    );
  });

  it('keeps at most 2,000 entries, counts what fell out, and cuts each one to 2,000 characters', async () => {
    const { debuggee, capture } = await attached();
    for (let i = 0; i < 2_500; i++)
      debuggee.event('Runtime.consoleAPICalled', {
        type: 'log',
        args: [stringArg(`line ${i}`)],
        timestamp: at,
      });
    debuggee.event('Runtime.consoleAPICalled', {
      type: 'log',
      args: [stringArg('x'.repeat(50 * 1024 * 1024))],
      timestamp: at,
      stackTrace: { callFrames: [{ url: `https://shop.test/${'p'.repeat(5_000)}`, lineNumber: -5 }] },
    });
    const { console, dropped } = capture.take();
    expect(console).toHaveLength(2_000);
    expect(console[0]?.text).toBe('line 501');
    expect(dropped.console).toBe(501);
    expect(console.at(-1)?.text).toHaveLength(2_000);
    expect(console.at(-1)?.source?.url).toHaveLength(2_048);
    expect(console.at(-1)?.source?.line).toBe(0);
  });
});

describe('main’s memory', () => {
  it('keeps no cut field’s original alive: 30 events of 4 MB fields keep well under 4 MB (security review of #371)', async () => {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const { debuggee, capture } = await attached();
    const huge = (i: number): string => `${i}:`.padEnd(4 * 1024 * 1024, 'x');
    /** In a frame of its own, so the test's own temporaries are gone before the heap is measured. */
    const feed = (): void => {
      for (let i = 0; i < 10; i++) {
        debuggee.event('Runtime.consoleAPICalled', {
          type: 'log',
          args: [stringArg(huge(i))],
          timestamp: at,
          stackTrace: { callFrames: [{ url: `https://shop.test/${huge(i)}`, lineNumber: 1 }] },
        });
        debuggee.event('Runtime.exceptionThrown', {
          timestamp: at,
          exceptionDetails: { text: 'Uncaught', exception: { type: 'object', description: huge(i) } },
        });
        debuggee.event('Network.requestWillBeSent', {
          requestId: String(i),
          type: 'XHR',
          timestamp: i,
          request: { url: `https://shop.test/${huge(i)}`, method: 'GET' },
        });
      }
    };
    gc();
    const before = process.memoryUsage().heapUsed;
    feed();
    gc();
    const kept = process.memoryUsage().heapUsed - before;
    expect(kept).toBeLessThan(4 * 1024 * 1024);
    const taken = capture.take();
    expect(taken.console).toHaveLength(20);
    expect(taken.network).toHaveLength(10);
  });
});

describe('the network', () => {
  it('maps a request from start to finish, reading no header but content-type and the router’s request id', async () => {
    const { debuggee, capture } = await attached();
    const cookie = 'session=very-secret';
    debuggee.event('Network.requestWillBeSent', {
      requestId: '1',
      type: 'XHR',
      timestamp: 10,
      wallTime: at / 1000,
      request: {
        url: 'https://shop.test/api/cart?id=4',
        method: 'POST',
        headers: { Cookie: cookie },
        postData: 'card=4111',
      },
    });
    debuggee.event('Network.responseReceived', {
      requestId: '1',
      type: 'XHR',
      timestamp: 10.2,
      response: {
        status: 201,
        mimeType: 'application/json',
        headers: {
          'X-Request-Id': ROUTER_ID,
          'Set-Cookie': cookie,
          'content-type': 'application/json',
        },
      },
    });
    debuggee.event('Network.loadingFinished', { requestId: '1', timestamp: 10.25, encodedDataLength: 512 });
    debuggee.event('Network.requestWillBeSent', {
      requestId: '2',
      type: 'Script',
      timestamp: 11,
      request: { url: 'https://cdn.example.com/lib.js', method: 'GET', headers: {} },
    });
    debuggee.event('Network.loadingFailed', {
      requestId: '2',
      timestamp: 11.5,
      errorText: 'net::ERR_BLOCKED_BY_CLIENT',
      canceled: false,
    });
    debuggee.event('Network.requestWillBeSent', {
      requestId: '3',
      type: 'Fetch',
      timestamp: 12,
      request: { url: 'https://shop.test/odd', method: 'GET' },
    });
    debuggee.event('Network.responseReceived', {
      requestId: '3',
      type: 'Fetch',
      timestamp: 12.1,
      response: { status: 200, mimeType: 'text/plain', headers: { 'x-request-id': 'not-ours' } },
    });
    const { network } = capture.take();
    expect(network).toEqual([
      {
        method: 'POST',
        url: 'https://shop.test/api/cart?id=4',
        type: 'xhr',
        status: 201,
        mime: 'application/json',
        bytes: 512,
        ms: 250,
        failed: null,
        blocked: false,
        requestId: ROUTER_ID,
      },
      {
        method: 'GET',
        url: 'https://cdn.example.com/lib.js',
        type: 'script',
        status: null,
        mime: null,
        bytes: null,
        ms: 500,
        failed: 'net::ERR_BLOCKED_BY_CLIENT',
        blocked: true,
        requestId: null,
      },
      {
        method: 'GET',
        url: 'https://shop.test/odd',
        type: 'fetch',
        status: 200,
        mime: 'text/plain',
        bytes: null,
        ms: null,
        failed: null,
        blocked: false,
        requestId: null,
      },
    ]);
    expect(JSON.stringify(network)).not.toContain('secret');
    expect(JSON.stringify(network)).not.toContain('4111');
  });

  it('cuts each field to the contract’s caps instead of failing the capture', async () => {
    const { debuggee, capture } = await attached();
    debuggee.event('Network.requestWillBeSent', {
      requestId: '1',
      type: 'Some Odd Type!',
      timestamp: 1,
      request: { url: `https://shop.test/${'u'.repeat(5_000)}`, method: 'GET /evil' },
    });
    debuggee.event('Network.responseReceived', {
      requestId: '1',
      timestamp: 1.1,
      response: { status: 4_242, mimeType: 'm'.repeat(1_000), headers: {} },
    });
    debuggee.event('Network.loadingFailed', { requestId: '1', timestamp: 0.5, errorText: 'e'.repeat(1_000) });
    const taken = capture.take();
    expect(taken.network[0]).toMatchObject({ method: 'OTHER', type: 'other', status: null, ms: 0 });
    expect(taken.network[0]?.url).toHaveLength(2_048);
    expect(taken.network[0]?.mime).toHaveLength(255);
    expect(taken.network[0]?.failed).toHaveLength(200);
    expect(MainCaptureSchema.safeParse({ png: 'AAAA', url: '', title: '', ...taken }).success).toBe(true);
  });

  it('keeps at most 2,000 requests and counts what fell out; a capture clears the buffers', async () => {
    const { debuggee, capture } = await attached();
    for (let i = 0; i < 2_100; i++)
      debuggee.event('Network.requestWillBeSent', {
        requestId: String(i),
        type: 'Image',
        timestamp: i,
        request: { url: `https://shop.test/${i}.png`, method: 'GET' },
      });
    const first = capture.take();
    expect(first.network).toHaveLength(2_000);
    expect(first.dropped.network).toBe(100);
    // A request that started before the capture finishes into nothing.
    debuggee.event('Network.loadingFinished', { requestId: '2099', timestamp: 3_000, encodedDataLength: 1 });
    expect(capture.take()).toEqual({ console: [], network: [], dropped: { console: 0, network: 0 } });
  });
});

describe('the scroll position', () => {
  it('is read in an isolated world main creates, never the page’s own, and again after a navigation', async () => {
    const { debuggee, capture } = await attached();
    let context = 7;
    debuggee.answers.set('Page.getFrameTree', () => ({ frameTree: { frame: { id: 'F1' } } }));
    debuggee.answers.set('Page.createIsolatedWorld', () => ({ executionContextId: context }));
    debuggee.answers.set('Runtime.evaluate', (params) => {
      if ((params as { contextId: number }).contextId !== context) throw new Error('Cannot find context');
      return { result: { type: 'object', value: [0, 640] } };
    });
    expect(await capture.readScroll()).toEqual({ x: 0, y: 640 });
    context = 8;
    expect(await capture.readScroll()).toEqual({ x: 0, y: 640 });
    const worlds = debuggee.commands.filter(({ method }) => method === 'Page.createIsolatedWorld');
    expect(worlds).toHaveLength(2);
    expect(worlds[0]?.params).toMatchObject({ frameId: 'F1', grantUniveralAccess: false });
    for (const { method, params } of debuggee.commands.filter(
      (command) => command.method === 'Runtime.evaluate',
    ))
      expect(params, method).toMatchObject({ returnByValue: true, contextId: expect.any(Number) as number });
  });

  it('is null when the page answers anything but two numbers', async () => {
    const { debuggee, capture } = await attached();
    debuggee.answers.set('Page.getFrameTree', () => ({ frameTree: { frame: { id: 'F1' } } }));
    debuggee.answers.set('Page.createIsolatedWorld', () => ({ executionContextId: 1 }));
    debuggee.answers.set('Runtime.evaluate', () => ({ result: { value: ['0', null] } }));
    expect(await capture.readScroll()).toBeNull();
  });

  it('never asks for a body, a cookie, post data or request interception', async () => {
    const { debuggee, capture } = await attached();
    debuggee.event('Network.requestWillBeSent', {
      requestId: '1',
      type: 'Document',
      timestamp: 1,
      request: { url: 'https://shop.test/', method: 'GET' },
    });
    capture.take();
    await capture.readScroll();
    for (const { method } of debuggee.commands)
      expect(method).toMatch(
        /^(Runtime\.enable|Log\.enable|Network\.enable|Page\.getFrameTree|Page\.createIsolatedWorld|Runtime\.evaluate)$/,
      );
  });
});

describe('fitPng', () => {
  it('keeps a screenshot that fits, and scales down one that doesn’t until it does', () => {
    const small = new FakeImage(1280, 800, 200_000);
    expect(Buffer.from(fitPng(small as unknown as NativeImage), 'base64')).toHaveLength(200_000);
    const huge = new FakeImage(6_000, 4_000, 40 * 1024 * 1024);
    const fitted = fitPng(huge as unknown as NativeImage);
    expect(Buffer.from(fitted, 'base64').length).toBeLessThanOrEqual(EVIDENCE_MAX_BYTES);
    expect(EvidenceDataSchema.safeParse(fitted).success).toBe(true);
  });
});
