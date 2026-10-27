import http from 'node:http';
import type net from 'node:net';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import { MessageChannel, parentPort, Worker, workerData, type MessagePort } from 'node:worker_threads';

import { createCapture, type Capture } from '../src/router/capture.ts';
import { listenLoopbackHttp, type RouterListener } from '../src/router/proxy.ts';

// The router's performance budget with capture (capture and snapshot design §6, WP 13.20b). Not a test: run it with
// `node packages/egress/test/router-capture.bench.ts` (BENCH_SECONDS per cell, default 3). The router runs on this
// thread as it does on its worker; the fixture site, the load and the core's end of the batches run on another
// thread, so this thread's event-loop use and heap are the router's own. For capture off and on, at 50, 200 and 1,000
// requests a second with 0, 4 and 64 KiB bodies both ways, it prints p50 and p99 time to the first byte, the event
// loop's use, and the most heap seen. Budget: p50 +0.5 ms, p99 +2 ms, +15% CPU at 200/s with 64 KiB, heap ≤ 64 MB.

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

/** The other thread: the site, the load, and the core taking each batch. */
async function load(port: MessagePort): Promise<void> {
  let answer = Buffer.alloc(0);
  const site = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': answer.length }).end(answer);
    });
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  port.on('message', (message: { type: 'cell'; router: number } & Cell) => {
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
        port.postMessage({
          p50: percentile(times, 50),
          p99: percentile(times, 99),
          sent,
          failed,
        } satisfies Sample);
      }, 20);
    }, message.seconds * 1000);
  });
  port.postMessage({ site: (site.address() as net.AddressInfo).port });
}

async function main(): Promise<void> {
  const seconds = Number(process.env['BENCH_SECONDS'] ?? 3);
  const control = new MessageChannel();
  const core = new MessageChannel();
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { control: control.port2, core: core.port2 },
    transferList: [control.port2, core.port2],
  });
  const sitePort = await new Promise<number>((resolve) =>
    control.port1.once('message', (message: { site: number }) => resolve(message.site)),
  );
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
    const sampler = setInterval(() => (heap = Math.max(heap, v8.getHeapStatistics().used_heap_size)), 100);
    const before = performance.eventLoopUtilization();
    control.port1.postMessage({ type: 'cell', router: router.port, ...cell });
    const sample = await new Promise<Sample>((resolve) => control.port1.once('message', resolve));
    const elu = performance.eventLoopUtilization(before).utilization;
    clearInterval(sampler);
    capture?.close();
    await router.close();
    return { ...sample, elu, heapMb: heap / 1024 / 1024 };
  };

  await run(false, { rps: 200, kib: 4, seconds: 1 }); // warm-up
  const rows: string[] = [
    '| capture | req/s | KiB | p50 ms | p99 ms | Δp50 | Δp99 | loop use | Δuse | heap MB | sent | failed |',
  ];
  rows.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const rps of RATES)
    for (const kib of SIZES) {
      const off = await run(false, { rps, kib, seconds });
      const on = await run(true, { rps, kib, seconds });
      const fixed = (n: number) => n.toFixed(2);
      const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
      rows.push(
        `| off | ${rps} | ${kib} | ${fixed(off.p50)} | ${fixed(off.p99)} | | | ${pct(off.elu)} | | ${off.heapMb.toFixed(1)} | ${off.sent} | ${off.failed} |`,
      );
      rows.push(
        `| on | ${rps} | ${kib} | ${fixed(on.p50)} | ${fixed(on.p99)} | ${fixed(on.p50 - off.p50)} | ${fixed(on.p99 - off.p99)} | ${pct(on.elu)} | ${pct(on.elu - off.elu)} | ${on.heapMb.toFixed(1)} | ${on.sent} | ${on.failed} |`,
      );
    }
  console.log(rows.join('\n'));
  await worker.terminate();
}

if (parentPort !== null && workerData !== null && (workerData as { control?: MessagePort }).control) {
  const { control, core } = workerData as { control: MessagePort; core: MessagePort };
  core.on('message', (message: { seq: number }) => core.postMessage(message.seq));
  void load(control);
} else if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
