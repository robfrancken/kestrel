// Shared by the cloud tool fakes in ./bin (WP 5.19 plan §3.11): knobs from FAKE_CLOUD_* variables, the real tools'
// messages for each failure reason, and loopback forwarding. POSIX only; each fake is spawned by absolute path.
//
// Knobs every fake reads:
//   FAKE_CLOUD_FAIL=<reason>     print the real tool's message for that CloudFailureReason and exit (aws 254, else 1)
//   FAKE_CLOUD_FAIL_ON=<command> only fail on this command (start-session, generate-db-auth-token, list-profiles,
//                                get-region, namespaces, services, pods, port-forward, config-view, get-access-token)
//   FAKE_CLOUD_EXIT_CODE=<n>     the exit code of a FAKE_CLOUD_FAIL failure instead
//   FAKE_CLOUD_LOG=<file>        append one JSON line per run: { tool, argv, cwd, env } (AWS_*, AZURE_*, KUBECONFIG,
//                                PATH)
//   FAKE_CLOUD_IGNORE_SIGTERM=1  (or the argument --ignore-sigterm) ignore SIGTERM, so only SIGKILL stops it
//   FAKE_CLOUD_READY_DELAY_MS=<n> wait before a tunnel's ready line; FAKE_CLOUD_HANG=1 never prints it
//   FAKE_CLOUD_UPSTREAM=<port | host:port> where a tunnel forwards each connection (default: what it was asked)

import { appendFileSync } from 'node:fs';
import net from 'node:net';

export const env = process.env;

/** argv without the fake-only `--ignore-sigterm`, which installs the handler. */
export function setup(tool) {
  const argv = process.argv.slice(2);
  const ignore = argv.includes('--ignore-sigterm') || env.FAKE_CLOUD_IGNORE_SIGTERM === '1';
  if (ignore) process.on('SIGTERM', () => undefined);
  const args = argv.filter((arg) => arg !== '--ignore-sigterm');
  if (env.FAKE_CLOUD_LOG) {
    const picked = Object.fromEntries(
      Object.entries(env).filter(
        ([name]) =>
          name.startsWith('AWS_') || name.startsWith('AZURE_') || name === 'KUBECONFIG' || name === 'PATH',
      ),
    );
    appendFileSync(
      env.FAKE_CLOUD_LOG,
      `${JSON.stringify({ tool, argv: args, cwd: process.cwd(), env: picked })}\n`,
    );
  }
  return args;
}

/** `--name=value` flags and the positional arguments. A flag given twice keeps its last value. */
export function parse(args) {
  const flags = {};
  const positional = [];
  for (const arg of args) {
    const match = /^--([A-Za-z0-9-]+)(?:=([\s\S]*))?$/.exec(arg);
    if (match) flags[match[1]] = match[2] ?? true;
    else positional.push(arg);
  }
  return { flags, positional };
}

/** Prints `message` to stderr and exits. */
export function die(message, code = 1) {
  process.stderr.write(message.endsWith('\n') ? message : `${message}\n`);
  process.exit(code);
}

/** Fails as FAKE_CLOUD_FAIL asks, with `messages[reason]`, when the command matches FAKE_CLOUD_FAIL_ON. */
export function failIfAsked(command, messages, code) {
  const reason = env.FAKE_CLOUD_FAIL;
  if (!reason) return;
  if (env.FAKE_CLOUD_FAIL_ON && env.FAKE_CLOUD_FAIL_ON !== command) return;
  const message = messages[reason];
  if (message === undefined) die(`fake: no message for FAKE_CLOUD_FAIL=${reason}`, 2);
  die(message, env.FAKE_CLOUD_EXIT_CODE ? Number(env.FAKE_CLOUD_EXIT_CODE) : code);
}

/** Hosts a fake may forward to: a test never reaches outside this computer. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** Where a connection goes: FAKE_CLOUD_UPSTREAM, else `host:port`; never a host that isn't loopback. */
export function upstream(host, port) {
  const knob = env.FAKE_CLOUD_UPSTREAM;
  const match = knob ? /^(?:(.*):)?(\d+)$/.exec(knob) : null;
  if (knob && !match) die(`fake: bad FAKE_CLOUD_UPSTREAM ${knob}`, 2);
  const target = match
    ? { host: match[1] || '127.0.0.1', port: Number(match[2]) }
    : { host, port: Number(port) };
  if (!LOOPBACK.has(target.host)) die(`fake: refusing to forward to ${target.host}, which isn't loopback`, 2);
  return target;
}

/** Pipes `socket` to `target` both ways, ending each side with the other. */
export function forward(socket, target, onEnd) {
  const out = net.connect(target.port, target.host);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    socket.destroy();
    out.destroy();
    onEnd?.();
  };
  socket.pipe(out).pipe(socket);
  for (const side of [socket, out]) {
    side.on('error', end);
    side.on('close', end);
  }
}

/** Calls `ready` after FAKE_CLOUD_READY_DELAY_MS, or never with FAKE_CLOUD_HANG=1. */
export function whenReady(ready) {
  if (env.FAKE_CLOUD_HANG === '1') return;
  setTimeout(ready, Number(env.FAKE_CLOUD_READY_DELAY_MS ?? 0));
}

/** Listens on `host:port` (0 = any free port); `onBusy` when the port is taken. */
export function listen(host, port, onConnection, onListening, onBusy) {
  const server = net.createServer(onConnection);
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') onBusy();
    else die(`fake: listen failed: ${error.code ?? error.message}`, 1);
  });
  server.listen(port, host, () => onListening(server.address().port, server));
  return server;
}
