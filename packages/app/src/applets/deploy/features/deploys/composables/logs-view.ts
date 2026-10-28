import {
  DEPLOY_LOG_FOLLOWS_MAX,
  toSuiteError,
  type DEPLOY_LOG_FOLLOW_ENDINGS,
  type DeployLogLine,
  type DeployLogSource,
  type DeployTarget,
} from '@suite/contracts';
import { onScopeDispose, shallowRef, watch, type Ref } from 'vue';

import { useShell } from '#app/shell/use-shell';
import { failureText } from './context';
import { serverParams } from './env';
import { appendLines, canReadEarlier, fromRead, prependRead, type SourceLog } from './logs';
import { serverReadable } from './releases';

// The Logs tab's state (deploy Phase 4 plan §3.2): the environment's sources on one of its Servers, the ones on screen
// (the first readable one to start with, at most DEPLOY_LOG_FOLLOWS_MAX), and their follows while Follow is on. A
// follow starts before its source's end is read, and lines that arrive meanwhile are appended after the read, so none
// fall between. Nothing is followed until the user presses Follow, and every follow stops when the tab goes away (its
// scope ends), a source is hidden, or Follow is pressed again; the core also stops a window's follows when it closes,
// and each one after 30 minutes (`ended`), which Keep following starts again.

export type FollowEnding = (typeof DEPLOY_LOG_FOLLOW_ENDINGS)[number];

export interface LogsView {
  sources: Ref<readonly DeployLogSource[]>;
  /** The sources on screen, in the order they were picked. */
  shown: Ref<readonly string[]>;
  logs: Ref<Readonly<Record<string, SourceLog>>>;
  following: Ref<boolean>;
  /** Lines each followed source skipped to keep up. */
  dropped: Ref<Readonly<Record<string, number>>>;
  /** Why a source's follow ended by itself. */
  ended: Ref<Readonly<Record<string, FollowEnding>>>;
  loading: Ref<boolean>;
  /** Why the last call failed, in words. */
  failure: Ref<string | null>;
  /** Reads the sources again; `keep` keeps the ones on screen and Follow. */
  load(keep?: boolean): Promise<void>;
  toggle(source: string): Promise<void>;
  setFollowing(on: boolean): Promise<void>;
  keepFollowing(source: string): Promise<void>;
  readEarlier(): Promise<void>;
}

type Entries<T> = Ref<Readonly<Record<string, T>>>;

function put<T>(entries: Entries<T>, source: string, value: T | undefined): void {
  const next = { ...entries.value };
  if (value === undefined) delete next[source];
  else next[source] = value;
  entries.value = next;
}

export function useLogsView(
  projectId: () => string | null,
  target: () => DeployTarget,
  serverId: () => string | null,
): LogsView {
  const ctx = useShell();
  const sources = shallowRef<readonly DeployLogSource[]>([]);
  const shown = shallowRef<readonly string[]>([]);
  const logs = shallowRef<Readonly<Record<string, SourceLog>>>({});
  const following = shallowRef(false);
  const dropped = shallowRef<Readonly<Record<string, number>>>({});
  const ended = shallowRef<Readonly<Record<string, FollowEnding>>>({});
  const loading = shallowRef(false);
  const failure = shallowRef<string | null>(null);
  /** The follows this view holds: followId → source. */
  const follows = new Map<string, string>();
  /** Lines followed while a source's end is read. */
  const waiting = new Map<string, DeployLogLine[]>();
  /** Bumped by each load and when the scope ends: answers to an earlier one are dropped. */
  let epoch = 0;

  const params = () => serverParams(projectId() ?? '', target(), serverId());
  const followed = (source: string): string | undefined => [...follows].find(([, of]) => of === source)?.[0];
  const fail = (error: unknown): void => {
    failure.value = failureText(toSuiteError(error), ctx.i18n);
  };

  function stop(followId: string): void {
    follows.delete(followId);
    void ctx.core.deploy.logs.unfollow({ followId }).catch(() => undefined);
  }

  function unfollow(source: string): void {
    for (const [followId, of] of [...follows]) if (of === source) stop(followId);
  }

  function release(): void {
    for (const followId of [...follows.keys()]) stop(followId);
  }

  /** Follows the source while Follow is on, then reads its end. */
  async function open(source: string): Promise<void> {
    const mine = epoch;
    const wanted = (): boolean => mine === epoch && shown.value.includes(source);
    if (following.value && followed(source) === undefined) {
      try {
        const { followId } = await ctx.core.deploy.logs.follow({ ...params(), source });
        // Follow pressed off and on again before this answered: another open holds the source's follow.
        const held = followed(source) !== undefined;
        follows.set(followId, source);
        if (held || !wanted() || !following.value) stop(followId);
        else put(ended, source, undefined);
      } catch (error) {
        if (wanted()) fail(error);
      }
    }
    if (!wanted()) return;
    const queued: DeployLogLine[] = [];
    waiting.set(source, queued);
    try {
      const read = await ctx.core.deploy.logs.read({ ...params(), source });
      if (wanted()) put(logs, source, appendLines(fromRead(read), queued));
    } catch (error) {
      if (wanted()) fail(error);
    } finally {
      if (waiting.get(source) === queued) waiting.delete(source);
    }
  }

  async function load(keep = false): Promise<void> {
    const mine = (epoch += 1);
    const kept = keep ? shown.value : [];
    release();
    if (!keep) following.value = false;
    sources.value = [];
    shown.value = [];
    logs.value = {};
    dropped.value = {};
    ended.value = {};
    failure.value = null;
    if (projectId() === null || !serverReadable(target())) return;
    loading.value = true;
    try {
      const found = await ctx.core.deploy.logs.sources(params());
      if (mine !== epoch) return;
      sources.value = found.sources;
      const readable = found.sources.filter((source) => source.available).map((source) => source.id);
      const again = kept.filter((source) => readable.includes(source));
      shown.value = again.length > 0 ? again : readable.slice(0, 1);
      await Promise.all(shown.value.map(open));
    } catch (error) {
      if (mine === epoch) fail(error);
    } finally {
      if (mine === epoch) loading.value = false;
    }
  }

  async function toggle(source: string): Promise<void> {
    if (shown.value.includes(source)) {
      shown.value = shown.value.filter((id) => id !== source);
      put(logs, source, undefined);
      put(dropped, source, undefined);
      put(ended, source, undefined);
      unfollow(source);
      return;
    }
    const found = sources.value.find((candidate) => candidate.id === source);
    if (found?.available !== true || shown.value.length >= DEPLOY_LOG_FOLLOWS_MAX) return;
    shown.value = [...shown.value, source];
    failure.value = null;
    await open(source);
  }

  async function setFollowing(on: boolean): Promise<void> {
    following.value = on;
    failure.value = null;
    if (!on) {
      release();
      return;
    }
    await Promise.all(shown.value.filter((source) => followed(source) === undefined).map(open));
  }

  async function keepFollowing(source: string): Promise<void> {
    put(ended, source, undefined);
    following.value = true;
    failure.value = null;
    await open(source);
  }

  async function readEarlier(): Promise<void> {
    const mine = epoch;
    await Promise.all(
      shown.value.map(async (source) => {
        const log = logs.value[source];
        if (log === undefined || !canReadEarlier(log)) return;
        try {
          const read = await ctx.core.deploy.logs.read({ ...params(), source, before: log.from ?? 0 });
          const now = logs.value[source];
          if (mine === epoch && now !== undefined && now.from === log.from)
            put(logs, source, prependRead(now, read));
        } catch (error) {
          if (mine === epoch) fail(error);
        }
      }),
    );
  }

  // Each value on its own: the target is a new object at every deploy.run.changed (review of #412).
  watch(
    [
      projectId,
      () => target().environmentKey,
      () => target().problem,
      () => target().settings !== null,
      serverId,
    ],
    () => void load(),
    { immediate: true },
  );
  onScopeDispose(
    ctx.core.on('deploy.logs.lines', (event) => {
      const source = follows.get(event.followId);
      if (source === undefined) return;
      const queued = waiting.get(source);
      const log = logs.value[source];
      if (queued) queued.push(...event.lines);
      else if (log) put(logs, source, appendLines(log, event.lines));
      if (event.dropped > 0) put(dropped, source, (dropped.value[source] ?? 0) + event.dropped);
      if (event.ended !== null) {
        follows.delete(event.followId);
        put(ended, source, event.ended);
      }
    }),
  );
  onScopeDispose(() => {
    epoch += 1;
    release();
  });
  return {
    sources,
    shown,
    logs,
    following,
    dropped,
    ended,
    loading,
    failure,
    load,
    toggle,
    setFollowing,
    keepFollowing,
    readEarlier,
  };
}
