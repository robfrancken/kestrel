import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { createEgressGate, memoryLedgerSink, type EgressGate } from '@suite/egress';
import { afterEach, beforeEach } from 'vitest';

import { aiOwner, AI_PURPOSE } from '#core/ai/egress';

// A local AI provider for the tests (WP 5.16 PR 2, plan §6 PR 2): a loopback HTTP server that answers from a script,
// speaks both SSE dialects, and records every request it gets, with its headers and body, and whether the client went
// away before the answer ended.

export interface RecordedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  /** The parsed body, or null. */
  json: Record<string, unknown> | null;
  /** The client closed the connection before the answer ended. */
  aborted: boolean;
}

/** One piece of an answer: text to write, or a pause first. */
export type Chunk = string | { delayMs: number; text?: string };

export interface Script {
  status?: number;
  headers?: Record<string, string>;
  /** Written one at a time; the answer ends after the last unless `hang`. */
  chunks?: Chunk[];
  /** Waits this long before sending the status and headers. */
  headersDelayMs?: number;
  /** Keeps the answer open after the last chunk. */
  hang?: boolean;
}

export interface MockProvider {
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  port: number;
  requests: RecordedRequest[];
  /** How each request is answered; 404 until a test sets it. */
  respond: (request: RecordedRequest) => Script;
  /** A gate whose only rule is `providerId`'s own, for this server. */
  gate(providerId?: string): EgressGate;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Writes `text`, waiting while the client is slow to read, so a client that stops reading is seen going away. */
async function write(res: http.ServerResponse, text: string): Promise<void> {
  if (res.write(text)) return;
  await new Promise<void>((resolve) => {
    res.once('drain', resolve);
    res.once('close', resolve);
  });
}

/** Starts a mock provider before each case and stops it after. */
export function useMockProvider(): MockProvider {
  const provider = { requests: [] } as unknown as MockProvider;
  let server: http.Server;
  const sockets = new Set<import('node:net').Socket>();
  beforeEach(async () => {
    provider.requests = [];
    provider.respond = () => ({ status: 404, chunks: ['{}'] });
    server = http.createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (part: Buffer) => parts.push(part));
      req.on('end', () => {
        const body = Buffer.concat(parts).toString('utf8');
        let json: Record<string, unknown> | null;
        try {
          json = JSON.parse(body) as Record<string, unknown>;
        } catch {
          json = null;
        }
        const recorded: RecordedRequest = {
          method: req.method ?? '',
          path: req.url ?? '/',
          headers: req.headers,
          body,
          json,
          aborted: false,
        };
        provider.requests.push(recorded);
        let ended = false;
        res.on('close', () => {
          if (!ended) recorded.aborted = true;
        });
        void (async () => {
          const script = provider.respond(recorded);
          if (script.headersDelayMs) await sleep(script.headersDelayMs);
          if (res.destroyed) return;
          res.writeHead(script.status ?? 200, script.headers ?? { 'content-type': 'text/event-stream' });
          res.flushHeaders();
          for (const chunk of script.chunks ?? []) {
            if (res.destroyed) return;
            if (typeof chunk === 'string') await write(res, chunk);
            else {
              await sleep(chunk.delayMs);
              if (res.destroyed) return;
              if (chunk.text !== undefined) await write(res, chunk.text);
            }
          }
          if (script.hang || res.destroyed) return;
          ended = true;
          res.end();
        })();
      });
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    provider.port = (server.address() as AddressInfo).port;
    provider.origin = `http://127.0.0.1:${provider.port}`;
  });
  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  provider.gate = (providerId = 'p1') => {
    const gate = createEgressGate({ sink: memoryLedgerSink() });
    gate.allowFor(
      aiOwner(providerId),
      [{ host: '127.0.0.1', port: provider.port, protocol: 'https' }],
      AI_PURPOSE,
    );
    return gate;
  };
  return provider;
}

/** Waits until `check` holds, for at most a second. */
export async function eventually(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await sleep(10);
  if (!check()) throw new Error('timed out waiting');
}

const sse = (event: string | null, data: unknown): string =>
  `${event === null ? '' : `event: ${event}\n`}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

/** Anthropic's Messages stream: message_start, a ping, one text_delta per text, message_delta, message_stop. */
export function anthropicStream(texts: string[], usage = { input: 25, output: 15 }): string[] {
  return [
    sse('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [],
        usage: { input_tokens: usage.input, output_tokens: 1 },
      },
    }),
    sse('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
    sse('ping', { type: 'ping' }),
    ...texts.map((text) =>
      sse('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      }),
    ),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: usage.output },
    }),
    sse('message_stop', { type: 'message_stop' }),
  ];
}

export const anthropicEvent = (type: string, data: Record<string, unknown>): string =>
  sse(type, { type, ...data });

/** OpenAI's Chat Completions stream: one chunk per text, the usage chunk, then [DONE]. */
export function openaiStream(
  texts: string[],
  usage: { input: number; output: number } | null = { input: 25, output: 15 },
): string[] {
  return [
    sse(null, {
      id: 'c1',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content: '' } }],
    }),
    ...texts.map((content) => sse(null, { id: 'c1', choices: [{ index: 0, delta: { content } }] })),
    sse(null, { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    ...(usage === null
      ? []
      : [
          sse(null, {
            id: 'c1',
            choices: [],
            usage: { prompt_tokens: usage.input, completion_tokens: usage.output },
          }),
        ]),
    sse(null, '[DONE]'),
  ];
}

export const openaiChunk = (data: unknown): string => sse(null, data);
