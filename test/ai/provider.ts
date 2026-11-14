import http from 'node:http';
import type { AddressInfo } from 'node:net';

// A local AI provider for the harness (WP 5.16 PR 9): a loopback HTTP server that answers both dialects, Anthropic's
// Messages API (`/v1/messages`) and OpenAI's Chat Completions (`/v1/chat/completions`), lists models on both, and
// records every request it gets. Each completion streams its answer in three pieces, 50 ms apart, so a case can cancel
// it; `next` makes the next requests fail or hang instead.

export interface ProviderRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export type Next = 'answer' | 'hang' | { status: number; body: unknown };

export interface LocalProvider {
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  port: number;
  requests: ProviderRequest[];
  /** How the next completions are answered, first first; `answer` once the list is empty. */
  next: Next[];
  close(): Promise<void>;
}

export const ANSWER = ['```sql\nUPDATE orders ', "SET note = 'checked' ", 'WHERE id = 1;\n```'];

const sse = (event: string | null, data: unknown): string =>
  `${event === null ? '' : `event: ${event}\n`}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

/** The answer's events in each dialect, and its end. */
function stream(anthropic: boolean): { pieces: string[]; end: string } {
  if (anthropic)
    return {
      pieces: [
        sse('message_start', {
          type: 'message_start',
          message: { usage: { input_tokens: 40, output_tokens: 1 } },
        }),
        ...ANSWER.map((text) =>
          sse('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text },
          }),
        ),
        sse('message_delta', { type: 'message_delta', delta: {}, usage: { output_tokens: 12 } }),
      ],
      end: sse('message_stop', { type: 'message_stop' }),
    };
  return {
    pieces: [
      ...ANSWER.map((content) => sse(null, { choices: [{ index: 0, delta: { content } }] })),
      sse(null, { choices: [], usage: { prompt_tokens: 40, completion_tokens: 12 } }),
    ],
    end: sse(null, '[DONE]'),
  };
}

export function startProvider(): Promise<LocalProvider> {
  const requests: ProviderRequest[] = [];
  const provider = { requests, next: [] as Next[] } as unknown as LocalProvider;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const path = req.url ?? '';
      requests.push({
        method: req.method ?? '',
        path,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (req.method === 'GET' && path.includes('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ data: [{ id: 'claude-sonnet-local' }, { id: 'local-model' }], has_more: false }),
        );
        return;
      }
      const next = provider.next.shift() ?? 'answer';
      if (next === 'hang') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        return;
      }
      if (next !== 'answer') {
        res.writeHead(next.status, { 'content-type': 'application/json', 'retry-after': '5' });
        res.end(JSON.stringify(next.body));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const { pieces, end } = stream(path.endsWith('/v1/messages'));
      const timer = setInterval(() => {
        const piece = pieces.shift();
        if (piece !== undefined) res.write(piece);
        else {
          clearInterval(timer);
          res.end(end);
        }
      }, 50);
      res.on('close', () => clearInterval(timer));
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      provider.port = (server.address() as AddressInfo).port;
      provider.origin = `http://127.0.0.1:${provider.port}`;
      provider.close = () =>
        new Promise((done) => {
          server.closeAllConnections();
          server.close(() => done());
        });
      resolve(provider);
    }),
  );
}
