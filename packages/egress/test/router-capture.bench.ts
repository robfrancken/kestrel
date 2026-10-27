import { fork } from 'node:child_process';
import http from 'node:http';
import type net from 'node:net';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import { MessageChannel, Worker, workerData, type MessagePort } from 'node:worker_threads';

import { createCapture, type Capture } from '../src/router/capture.ts';
import { listenLoopbackHttp, type RouterListener } from '../src/router/proxy.ts';

// The router's performance budget with capture (capture and snapshot design §6, WP 13.20b). Not a test: run it with
// `node packages/egress/test/router-capture.bench.ts` (BENCH_SECONDS per cell, default 10, enough for a p99). The
// router runs on this process's main thread as it does on its worker; the core's end of the batches runs on a worker
// thread, as the core does; the fixture site and the load run in a separate process, so neither takes this process's
// CPU or memory. For capture off and on, at 50, 200 and 1,000 requests a second with 0, 4 and 64 KiB bodies both ways,
// it prints p50 and p99 time to the first byte, the router thread's event-loop use, the most heap it used, and the most
// ArrayBuffer memory (kept bodies are ArrayBuffers) the process held. Budget: p50 +0.5 ms, p99 +2 ms, +15% CPU at
// 200/s with 64 KiB, capture's memory ≤ 64 MB. The run on an idle machine is the manual check SITES-20.

interface Cell {
  rps: number;
  kib: number;
  seconds: number;
}
type Sample = { p50: number; p99: number; sent: number; failed: number };

const RATES = [50, 200, 1000];
const SIZES = [0, 4, 64];

function percentile(sorted: number[], p: number): number {
  return sorted.length === 0
    ? NaN
    : sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

/** The other process: the fixture site and the load. */
async function load(): Promise<void> {
  const reply = (message: unknown) => process.send?.(message);
  let answer = Buffer.alloc(0);
  const site = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': answer.length }).end(answer);
    });
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  process.on('message', (message: { type: 'cell'; router: number } & Cell) => {
    answer = Buffer.alloc(message.kib * 1024, 'a');
    const body = Buffer.alloc(message.kib * 1024, 'b');
    const times: number[] = [];
    let sent = 0;
    let failed = 0;
    let open = 0;
    const one = () => {
      sent += 1;
      open += 1;
      const start = performance.now();
      const req = http.request(
        {
          agent,
          host: '127.0.0.1',
          port: message.router,
          method: body.length === 0 ? 'GET' : 'POST',
          path: '/bench?x=1',
          headers: {
            Host: `shop.localhost:${message.router}`,
            'Content-Type': 'application/json',
            'Content-Length': body.length,
          },
        },
        (res) => {
          times.push(performance.now() - start);
          res.resume();
          res.on('end', () => void (open -= 1));
        },
      );
      req.on('error', () => {
        failed += 1;
        open -= 1;
      });
      req.end(body);
    };
    // Ticks of 10 ms, each sending its share of the rate.
    const perTick = message.rps / 100;
    let owed = 0;
    const tick = setInterval(() => {
      owed += perTick;
      for (; owed >= 1; owed -= 1) one();
    }, 10);
    setTimeout(() => {
      clearInterval(tick);
      const wait = setInterval(() => {
        if (open > 0) return;
        clearInterval(wait);
        times.sort((a, b) => a - b);
        reply({
          p50: percentile(times, 50),
          p99: percentile(times, 99),
          sent,
          failed,
        } satisfies Sample);
      }, 20);
    }, message.seconds * 1000);
  });
  reply({ site: (site.address() as net.AddressInfo).port });
}

async function main(): Promise<void> {
  const seconds = Number(process.env['BENCH_SECONDS'] ?? 10);
  const child = fork(fileURLToPath(import.meta.url), ['load'], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const answer = <T>(message?: unknown): Promise<T> =>
    new Promise((resolve) => {
      child.once('message', (reply) => resolve(reply as T));
      if (message !== undefined) child.send(message as object);
    });
  const core = new MessageChannel();
  const coreEnd = new Worker(new URL(import.meta.url), {
    workerData: { core: core.port2 },
    transferList: [core.port2],
  });
  const sitePort = (await answer<{ site: number }>()).site;
  const routes = new Map([['shop.localhost', { host: 'shop.localhost', port: sitePort, link: null }]]);
  const pages = {
    unknown: { title: '', body: '' },
    stopped: { title: '', body: '' },
    unreachable: { title: '', body: '' },
  };

  let capture: Capture | null = null;
  core.port1.on('message', (seq: number) => capture?.acked(seq));
  const run = async (on: boolean, cell: Cell) => {
    capture = on
      ? createCapture({
          post: (batch, transfer) => core.port1.postMessage({ seq: batch.seq, batch }, transfer),
        })
      : null;
    capture?.setSites([{ siteId: 'site-shop', hosts: ['shop.localhost'], mode: 'http' }]);
    const router: RouterListener = await listenLoopbackHttp(
      0,
      (host) => routes.get(host),
      pages,
      capture ? { capture } : {},
    );
    let heap = 0;
    let buffers = 0;
    const sampler = setInterval(() => {
      heap = Math.max(heap, v8.getHeapStatistics().used_heap_size);
      buffers = Math.max(buffers, process.memoryUsage().arrayBuffers);
    }, 100);
    const before = performance.eventLoopUtilization();
    const sample = await answer<Sample>({ type: 'cell', router: router.port, ...cell });
    const elu = performance.eventLoopUtilization(before).utilization;
    clearInterval(sampler);
    capture?.close();
    await router.close();
    return { ...sample, elu, heapMb: heap / 1024 / 1024, buffersMb: buffers / 1024 / 1024 };
  };

  try {
    await run(false, { rps: 200, kib: 4, seconds: 1 }); // warm-up
    const rows: string[] = [
      '| capture | req/s | KiB | p50 ms | p99 ms | Δp50 | Δp99 | loop use | Δuse | heap MB | buffers MB | sent | failed |',
    ];
    rows.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const rps of RATES)
      for (const kib of SIZES) {
        const off = await run(false, { rps, kib, seconds });
        const on = await run(true, { rps, kib, seconds });
        const fixed = (n: number) => n.toFixed(2);
        const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
        const mb = (n: number) => n.toFixed(1);
        rows.push(
          `| off | ${rps} | ${kib} | ${fixed(off.p50)} | ${fixed(off.p99)} | | | ${pct(off.elu)} | | ${mb(off.heapMb)} | ${mb(off.buffersMb)} | ${off.sent} | ${off.failed} |`,
        );
        rows.push(
          `| on | ${rps} | ${kib} | ${fixed(on.p50)} | ${fixed(on.p99)} | ${fixed(on.p50 - off.p50)} | ${fixed(on.p99 - off.p99)} | ${pct(on.elu)} | ${pct(on.elu - off.elu)} | ${mb(on.heapMb)} | ${mb(on.buffersMb)} | ${on.sent} | ${on.failed} |`,
        );
      }
    console.log(rows.join('\n'));
  } finally {
    child.kill();
    await coreEnd.terminate();
  }
}

if (workerData !== null && (workerData as { core?: MessagePort } | null)?.core) {
  // The core's end: it takes each batch at once.
  const { core } = workerData as { core: MessagePort };
  core.on('message', (message: { seq: number }) => core.postMessage(message.seq));
} else if (process.argv[2] === 'load') {
  void load();
} else if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
