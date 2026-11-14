import http from 'node:http';
import type { AddressInfo } from 'node:net';

// A local OpenAI-compatible AI provider on loopback for the e2e specs that send to AI (WPs 5.16 and 5.17; review Phase
// 3 plan §3.2.4): it lists one model, records the user text of every completion, and streams `answer` in two pieces.

export interface LocalProvider {
  origin: string;
  /** The user text of every completion, in order. */
  sent: string[];
  close(): Promise<void>;
}

/** An OpenAI-compatible provider on loopback: a model list, and `answer` streamed in two pieces. */
export function startProvider(answer: string): Promise<LocalProvider> {
  const sent: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: { role: string; content: string }[];
      };
      sent.push(body.messages.find((m) => m.role === 'user')?.content ?? '');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const half = Math.floor(answer.length / 2);
      for (const content of [answer.slice(0, half), answer.slice(half)])
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        sent,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      }),
    ),
  );
}
