import {
  DEPLOY_LOG_FOLLOWS_MAX,
  DEPLOY_LOG_LINE_MAX_BYTES,
  DEPLOY_LOG_READ_MAX_BYTES,
  DEPLOY_LOG_LINES_MAX,
  suiteError,
  type DeployLogLine,
  type DeployLogRead,
  type DeployLogSource,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { MockState } from '#mock-core/runtime/state';
import { machineOf } from './machine';
import { clampBytes, refusal } from './refusals';
import { deployStore } from './store';
import { serverOf, usableTarget } from './target';
import { managedName, workerLogFolder } from './templates';

// An environment's logs in the mock (deploy Phase 4 plan §3.2): the sources the core would resolve, canned lines
// already masked on the "Server" (a `.env` value reads `[masked]`), and follows that send a few lines to their window.
// Root's logs need root or passwordless sudo (shop-prod's sudo asks for a password: `sudoRequired`).

interface Params {
  projectId: string;
  environmentKey: string;
  serverId?: string | undefined;
}

function sources(mock: MockState, params: Params): DeployLogSource[] {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const server = serverOf(target, params.serverId);
  const { privilege } = machineOf(mock, server.id);
  const root = privilege === 'root' || privilege === 'sudo';
  const { path, site, workers } = target.settings;
  const php = site?.php ?? target.recipe.php;
  // As the core: the script strategy runs in its checkout, and a root login reads no app log, since the app's user
  // could point it at any file.
  const app = `${path}${target.recipe.strategy === 'script' ? '' : '/current'}/storage/logs/laravel.log`;
  const asRoot = (available: boolean, missing: DeployLogSource['reason']) =>
    !available
      ? { available: false, reason: missing }
      : root
        ? { available: true, reason: null }
        : { available: false, reason: 'sudoRequired' as const };
  const name = managedName(path);
  return [
    {
      id: 'app',
      kind: 'app',
      path: app,
      ...(server.user === 'root'
        ? { available: false, reason: 'unsafeLogPath' as const }
        : { available: true, reason: null }),
    },
    {
      id: 'nginxAccess',
      kind: 'nginxAccess',
      path: `/var/log/nginx/${name}.access.log`,
      ...asRoot(site !== undefined, 'noSite'),
    },
    {
      id: 'nginxError',
      kind: 'nginxError',
      path: `/var/log/nginx/${name}.error.log`,
      ...asRoot(site !== undefined, 'noSite'),
    },
    {
      id: 'phpFpm',
      kind: 'phpFpm',
      path: `/var/log/php${php ?? ''}-fpm.log`,
      ...asRoot(php !== null && php !== undefined, 'noPhp'),
    },
    ...(workers ?? []).map((worker) => ({
      id: `worker:${worker.name}`,
      kind: 'worker' as const,
      path: `${workerLogFolder(path)}/${worker.name}.log`,
      ...asRoot(true, null),
    })),
  ];
}

/** Canned lines for a source: a Laravel log with a masked secret, nginx's access and error lines, and so on. */
function cannedLines(mock: MockState, source: DeployLogSource): string[] {
  const at = (minutes: number) => new Date(mock.now().getTime() - minutes * 60_000).toISOString();
  const laravel = (minutes: number, text: string) =>
    `[${at(minutes).slice(0, 19).replace('T', ' ')}] production.${text}`;
  switch (source.kind) {
    case 'app':
      return [
        laravel(42, 'INFO: Order 1042 paid'),
        laravel(31, 'ERROR: SQLSTATE[HY000] [2002] Connection refused (DB_PASSWORD=[masked])'),
        laravel(12, 'WARNING: Cache miss storm on products.index'),
        laravel(2, 'INFO: Order 1043 paid'),
        `${'x'.repeat(DEPLOY_LOG_LINE_MAX_BYTES + 100)}`,
      ];
    case 'nginxAccess':
      return [
        `203.0.113.7 - - [${at(5)}] "GET /up HTTP/1.1" 200 2 "-" "curl/8.5.0"`,
        `198.51.100.4 - - [${at(1)}] "POST /checkout HTTP/2.0" 302 0 "-" "Mozilla/5.0"`,
      ];
    case 'nginxError':
      return [`${at(20).slice(0, 19).replace('T', ' ')} [error] 812#0: *88 upstream timed out`];
    case 'phpFpm':
      return [
        `[${at(60)}] NOTICE: fpm is running, pid 812`,
        `[${at(15)}] WARNING: [pool www] server reached pm.max_children`,
      ];
    case 'worker':
      return [`${at(3)} Processing: App\\Jobs\\SendReceipt`, `${at(3)} Processed:  App\\Jobs\\SendReceipt`];
  }
}

const lineOf = (text: string): DeployLogLine => {
  const cut = new TextEncoder().encode(text).length > DEPLOY_LOG_LINE_MAX_BYTES;
  const stamp = /(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(text);
  return {
    text: cut ? `${clampBytes(text, DEPLOY_LOG_LINE_MAX_BYTES - 3)}…` : text,
    cut,
    at: stamp ? `${stamp[1]}T${stamp[2]}Z` : null,
  };
};

function source(mock: MockState, params: Params & { source: string }): DeployLogSource {
  const found = sources(mock, params).find((s) => s.id === params.source);
  if (!found) throw suiteError('NOT_FOUND', `${params.source} isn’t one of this environment’s logs`);
  if (!found.available)
    throw refusal(
      'INVALID_INPUT',
      'sourceUnavailable',
      `${params.source} can’t be read (${found.reason ?? 'unknown'})`,
    );
  return found;
}

export const logSources = (mock: MockState, params: Params): { sources: DeployLogSource[] } => ({
  sources: sources(mock, params),
});

/** The lines before byte `before` (absent: the end), as one window of the file. */
export function readLog(
  mock: MockState,
  params: Params & { source: string; before?: number | undefined },
): DeployLogRead {
  const lines = cannedLines(mock, source(mock, params));
  const encoder = new TextEncoder();
  const offsets: number[] = [];
  let total = 0;
  for (const line of lines) {
    offsets.push(total);
    total += encoder.encode(line).length + 1;
  }
  const end = Math.min(params.before ?? total, total);
  const kept: number[] = [];
  let bytes = 0;
  for (let n = lines.length - 1; n >= 0; n--) {
    const length = encoder.encode(lines[n]).length + 1;
    if (offsets[n]! + length > end) continue;
    if (bytes + length > DEPLOY_LOG_READ_MAX_BYTES || kept.length >= DEPLOY_LOG_LINES_MAX) break;
    bytes += length;
    kept.unshift(n);
  }
  const from = kept.length === 0 ? end : offsets[kept[0]!]!;
  return { lines: kept.map((n) => lineOf(lines[n]!)), from, atStart: from === 0 };
}

export function followLog(
  mock: MockState,
  params: Params & { source: string },
  origin: OriginPort,
): { followId: string } {
  const found = source(mock, params);
  const { follows } = deployStore(mock);
  if ([...follows.values()].filter((f) => f.origin.id === origin.id).length >= DEPLOY_LOG_FOLLOWS_MAX)
    throw refusal('INVALID_INPUT', 'followLimit', `A window follows at most ${DEPLOY_LOG_FOLLOWS_MAX} logs`);
  const followId = mock.runtimeId('follow');
  const record = { origin, timer: null as ReturnType<typeof setTimeout> | null };
  follows.set(followId, record);
  record.timer = setTimeout(() => {
    record.timer = null;
    if (!follows.has(followId)) return;
    const text = found.kind === 'app' ? 'production.INFO: Order 1044 paid' : `${found.id}: a new line`;
    mock.events.toOrigin(origin, 'deploy.logs.lines', {
      followId,
      lines: [lineOf(`[${mock.iso()}] ${text}`)],
      dropped: 0,
      ended: null,
    });
  }, 10);
  return { followId };
}

export function unfollowLog(mock: MockState, followId: string): void {
  const { follows } = deployStore(mock);
  const follow = follows.get(followId);
  if (!follow) return;
  if (follow.timer) clearTimeout(follow.timer);
  follows.delete(followId);
}
