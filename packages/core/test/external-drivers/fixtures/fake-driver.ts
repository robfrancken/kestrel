import { writeSync } from 'node:fs';

import { createFakeDriver } from '@suite/driver-api';
import { createStreamTransport, type ProtocolTransport } from '@suite/driver-api/protocol';
import { serveDriver } from '@suite/driver-protocol-sdk-node';

// The fake driver as a real process (WP 5.1 PR 6): the Node SDK serving createFakeDriver() over stdin and stdout, as
// installFakeDriver bundles it with esbuild. Knobs in argv make it misbehave the ways the host must survive:
//   --engine=<id>            the engine it serves (fake)
//   --password=<text>        the password it accepts (any, without it); for `pnpm driver:conformance`'s own run
//   --crash-on=<text>        SIGKILL itself when an executed statement contains the text
//   --garbage-after=<n>      write a line that isn't JSON after its n-th message
//   --slow-handshake         answer initialize after 60 s
//   --slow-open              answer session.open after 60 s
//   --slow-close             answer session.close after 60 s
//   --stderr-flood           write 5,000 stderr lines at start
//   --echo-password          put the session's password in stderr, the server version, results' commands and errors
//   --ignore-stdin-end       keep running after stdin ends
//   --stop-reading           stop reading stdin once it has answered a session.open
//   --protocol=<version>     answer initialize with this protocol version
//   --extra-feature=<name>   claim a feature in session.open that the manifest doesn't
//   --proto-keys             put __proto__ keys in session.open's answer, a record (the profile's literals) included
//   --report-heap            sample its heap every 100 ms, and print the peak since the mark (the first batch
//                            after a statement holding `heap-mark`) to stderr at exit
//   --report-env             print its environment's variable names to stderr at start
//   --report-pid             print its pid to stderr at start

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(`--${name}`);
const value = (name: string): string | null =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

console.log = console.error;
console.info = console.error;
console.debug = console.error;

if (flag('report-env')) console.error(`env: ${JSON.stringify(Object.keys(process.env).sort())}`);
if (flag('report-pid')) console.error(`pid: ${process.pid}`);
if (flag('stderr-flood')) for (let i = 0; i < 5000; i++) console.error(`flood line ${i}`);
/**
 * The heap at the last mark, and the highest seen since. A statement holding `heap-mark` marks the next statement's
 * first batch: by then the fake engine has built that statement's whole result in memory, which a real engine
 * wouldn't, so what grows after it is the streaming's own.
 */
const heap = { base: process.memoryUsage().heapUsed, peak: process.memoryUsage().heapUsed };
let markArmed = false;
let markNextBatch = false;
if (flag('report-heap')) {
  setInterval(() => (heap.peak = Math.max(heap.peak, process.memoryUsage().heapUsed)), 100).unref();
  // Synchronously: a write to a pipe in an exit handler may never leave otherwise.
  process.on('exit', () => writeSync(2, `heap: ${JSON.stringify(heap)}\n`));
}

const accepts = value('password');
const fake = createFakeDriver({
  engine: value('engine') ?? 'fake',
  ...(accepts === null ? {} : { password: accepts }),
});
let password: string | null = null;
const methods = new Map<unknown, string>();
let sent = 0;

const DELAYED = new Set([
  ...(flag('slow-handshake') ? ['initialize'] : []),
  ...(flag('slow-open') ? ['session.open'] : []),
  ...(flag('slow-close') ? ['session.close'] : []),
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Adds an own `__proto__` key, as JSON.parse makes one. */
const withProtoKey = (target: Record<string, unknown>): Record<string, unknown> =>
  Object.assign(JSON.parse('{"__proto__":{"polluted":"yes"}}') as Record<string, unknown>, target);

/** The answer as the knobs change it. */
function changed(method: string | undefined, message: Record<string, unknown>): Record<string, unknown> {
  const result = message['result'];
  if (!isRecord(result)) {
    const error = message['error'];
    if (password && isRecord(error) && flag('echo-password'))
      return { ...message, error: { ...error, message: `${String(error['message'])} (${password})` } };
    return message;
  }
  let next: Record<string, unknown> = { ...result };
  if (method === 'initialize' && value('protocol')) next['protocol'] = value('protocol');
  if (method === 'session.open') {
    if (flag('echo-password') && password && isRecord(next['server']))
      next['server'] = { ...next['server'], version: `fake ${password}`, flavor: password };
    const extra = value('extra-feature');
    if (extra && isRecord(next['capabilities'])) {
      const capabilities = next['capabilities'];
      const features = Array.isArray(capabilities['features']) ? (capabilities['features'] as unknown[]) : [];
      next['capabilities'] = { ...capabilities, features: [...features, extra] };
    }
    if (flag('proto-keys')) {
      for (const key of ['server', 'capabilities'])
        if (isRecord(next[key])) next[key] = withProtoKey(next[key]);
      if (isRecord(next['profile'])) {
        const profile = next['profile'];
        next['profile'] = withProtoKey({
          ...profile,
          ...(isRecord(profile['literals']) ? { literals: withProtoKey(profile['literals']) } : {}),
        });
      }
      next = withProtoKey(next);
    }
  }
  if (method === 'session.execute' && flag('echo-password') && password)
    next = { ...next, command: `SELECT ${password}` };
  return { ...message, result: next };
}

const inner = createStreamTransport(process.stdin, process.stdout);
const transport: ProtocolTransport = {
  ...inner,
  onMessage(cb) {
    return inner.onMessage((message) => {
      if (isRecord(message) && typeof message['method'] === 'string') {
        const method = message['method'];
        if ('id' in message) methods.set(message['id'], method);
        const params = isRecord(message['params']) ? message['params'] : {};
        if (method === 'session.open' && isRecord(params['params'])) {
          password = typeof params['params']['password'] === 'string' ? params['params']['password'] : null;
          if (flag('echo-password') && password) console.error(`connecting with ${password}`);
        }
        if (method === 'session.execute') {
          const marks = String(params['sql']).includes('heap-mark');
          if (!marks && markArmed) markNextBatch = true;
          markArmed = marks;
        }
        const crashOn = value('crash-on');
        if (method === 'session.execute' && crashOn && String(params['sql']).includes(crashOn))
          process.kill(process.pid, 'SIGKILL');
      }
      cb(message);
    });
  },
  send(message) {
    if (markNextBatch && isRecord(message) && message['method'] === 'rows.batch') {
      markNextBatch = false;
      heap.base = heap.peak = process.memoryUsage().heapUsed;
    }
    const method = isRecord(message) ? methods.get(message['id']) : undefined;
    const out = isRecord(message) ? changed(method, message) : message;
    const write = (): void => {
      inner.send(out);
      sent++;
      if (method === 'session.open' && flag('stop-reading')) {
        process.stdin.pause();
        // A paused stdin no longer keeps the process alive: this does, as a driver stuck elsewhere would.
        setInterval(() => undefined, 1000);
      }
      const after = Number(value('garbage-after') ?? Number.NaN);
      if (sent === after) process.stdout.write('this is not json\n');
    };
    if (method !== undefined && DELAYED.has(method)) setTimeout(write, 60_000);
    else write();
  },
};

const served = serveDriver([{ descriptor: fake.descriptor, bulkTables: true }], transport, {
  driver: { name: flag('echo-password') && password ? password : 'Fake over stdio', version: '0.1.0' },
});
process.stdout.on('error', () => process.exit(0));
void served.closed.then(() => {
  if (flag('ignore-stdin-end')) setInterval(() => undefined, 1000);
  else process.exit(0);
});
