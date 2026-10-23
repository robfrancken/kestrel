import { randomBytes } from 'node:crypto';

import {
  DEPLOY_HISTORY_MAX,
  DEPLOY_ID_PATTERN,
  DeployHistoryEntrySchema,
  DeployReleaseIdSchema,
  type DeployHistoryEntry,
  type DeployLockState,
  type DeployStrategy,
} from '@suite/contracts';

import { shellQuote } from '#core/util/shell-quote';
import { deployMetaDir, otherStrategy } from './layout';
import type { ReleaseMeta, ServerDeployState } from './types';

// What the server's metadata folder says (deploy applet design §3.3 and §3.7), read with one read-only command: the
// release `current` points to, each release folder with its metadata, the lock's owner (whether its process is alive,
// and whether its run waits at the barrier between preswitch and switch), the other strategy's lock at the same path,
// and the last DEPLOY_HISTORY_MAX lines of history.jsonl. Every
// line is framed with a random marker; a line that doesn't parse as what it claims is skipped, since other machines and
// people write these files too.

const LOCK_STATES: readonly DeployLockState[] = ['preparing', 'prepared', 'activating'];

/** The read-only bash script. `path` is a validated deploy path; every value is shell-quoted. */
export function readScript(path: string, strategy: DeployStrategy, marker: string): string {
  return [
    `P=${shellQuote(path)}; M=${shellQuote(deployMetaDir(path, strategy))}; K=${shellQuote(marker)}`,
    `O=${shellQuote(deployMetaDir(path, otherStrategy(strategy)))}`,
    'shopt -s nullglob',
    `emit() { printf '\\036%s\\037%s\\n' "$K" "$1"; }`,
    `release_id() { [[ "$1" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{7,40}$ ]]; }`,
    `c=$(readlink -- "$P/current" 2>/dev/null || true); c=\${c#releases/}`,
    `if release_id "$c"; then emit "{\\"type\\":\\"current\\",\\"releaseId\\":\\"$c\\"}"; fi`,
    `for d in "$P"/releases/*/; do n=$(basename -- "$d"); release_id "$n" || continue;` +
      ` m=$(head -c 4096 -- "$M/releases/$n.json" 2>/dev/null | head -n 1);` +
      ` emit "{\\"type\\":\\"release\\",\\"releaseId\\":\\"$n\\"}";` +
      ` [ -z "$m" ] || emit "{\\"type\\":\\"meta\\",\\"releaseId\\":\\"$n\\",\\"meta\\":$m}"; done`,
    // lock <metadata folder> <event type>. Waiting (deploy Phase 2 plan §3.7): an `activating` owner whose preswitch
    // ended ok and whose switch hasn't started. The owner's deploy id names its run folder only when it is one segment.
    `lock() { if [ -f "$1/lock/owner.json" ]; then o=$(head -c 4096 -- "$1/lock/owner.json" | head -n 1);` +
      ` p=$(printf '%s' "$o" | sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p');` +
      ` a=false; if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then a=true; fi;` +
      ` d=$(printf '%s' "$o" | sed -n 's/.*"deployId":"\\([A-Za-z0-9_-]*\\)".*/\\1/p'); r="$1/runs/$d"; w=false;` +
      ` if [ -n "$d" ] && [[ "$o" == *'"state":"activating"'* ]] && [ ! -e "$r/switch.pid" ] &&` +
      ` grep -qF -- '"result":"ok"' "$r/preswitch.status" 2>/dev/null; then w=true; fi;` +
      ` emit "{\\"type\\":\\"$2\\",\\"alive\\":$a,\\"waiting\\":$w,\\"owner\\":\${o:-null}}"; fi; }`,
    'lock "$M" lock; lock "$O" otherLock',
    `if [ -f "$M/history.jsonl" ]; then tail -n ${DEPLOY_HISTORY_MAX} -- "$M/history.jsonl" | while IFS= read -r h; do` +
      ` emit "{\\"type\\":\\"history\\",\\"entry\\":$h}"; done; fi`,
    'true',
  ].join('\n');
}

export function newReadMarker(): string {
  return randomBytes(16).toString('hex');
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function releaseMeta(releaseId: string, meta: unknown): ReleaseMeta {
  const fields = isObject(meta) ? meta : {};
  const ran = fields['migrationsRan'];
  return {
    releaseId,
    sha: text(fields['sha']),
    branch: text(fields['branch']),
    deployId: text(fields['deployId']),
    by: text(fields['by']),
    preparedAt: text(fields['preparedAt']),
    activatedAt: text(fields['activatedAt']),
    migrationsRan: Number.isInteger(ran) && (ran as number) >= 0 ? (ran as number) : 0,
  };
}

function lockOwner(owner: unknown, alive: boolean, waiting: boolean): ServerDeployState['lock'] {
  if (!isObject(owner)) return null;
  const { deployId, by, state, pid, since, releaseId } = owner;
  if (typeof deployId !== 'string' || !DEPLOY_ID_PATTERN.test(deployId)) return null;
  if (!LOCK_STATES.includes(state as DeployLockState) || typeof since !== 'string') return null;
  return {
    deployId,
    by: typeof by === 'string' ? by : '',
    state: state as DeployLockState,
    since,
    pid: Number.isInteger(pid) ? (pid as number) : null,
    alive,
    releaseId: DeployReleaseIdSchema.safeParse(releaseId).success ? (releaseId as string) : null,
    waiting,
  };
}

/** The read command's output as server state. */
export function parseRead(output: string, marker: string): ServerDeployState {
  const prefix = `\u001e${marker}\u001f`;
  const state: ServerDeployState = { current: null, releases: [], lock: null, otherLock: null, history: [] };
  const history: DeployHistoryEntry[] = [];
  const releases = new Map<string, ReleaseMeta>();
  for (const line of output.split('\n')) {
    if (!line.startsWith(prefix)) continue;
    let event: unknown;
    try {
      event = JSON.parse(line.slice(prefix.length));
    } catch {
      continue;
    }
    if (!isObject(event)) continue;
    switch (event['type']) {
      case 'current':
        if (DeployReleaseIdSchema.safeParse(event['releaseId']).success)
          state.current = event['releaseId'] as string;
        break;
      case 'release':
        if (DeployReleaseIdSchema.safeParse(event['releaseId']).success)
          releases.set(event['releaseId'] as string, releaseMeta(event['releaseId'] as string, null));
        break;
      case 'meta':
        // A separate line, so a release whose metadata file is broken is still listed.
        if (releases.has(event['releaseId'] as string))
          releases.set(
            event['releaseId'] as string,
            releaseMeta(event['releaseId'] as string, event['meta']),
          );
        break;
      case 'lock':
      case 'otherLock':
        state[event['type']] = lockOwner(event['owner'], event['alive'] === true, event['waiting'] === true);
        break;
      case 'history': {
        const entry = DeployHistoryEntrySchema.safeParse(event['entry']);
        if (entry.success) history.push(entry.data);
        break;
      }
    }
  }
  // Release ids start with their UTC time, so the name order is the age order.
  state.releases = [...releases.values()].sort((a, b) => (a.releaseId < b.releaseId ? 1 : -1));
  state.history = history.reverse().slice(0, DEPLOY_HISTORY_MAX);
  return state;
}
