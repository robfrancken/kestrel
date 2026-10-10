import type { ConnectionConfig, ExternalSource, ImportCandidate } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, ref, shallowRef } from 'vue';

// The import wizard's state (WP 2.8 item 5): source → candidates → passwords → group → summary. The core parses the
// other apps' files and keeps any passwords it read; this side only ever sees `secretsIncluded`.

export type Step = 'source' | 'candidates' | 'passwords' | 'group' | 'summary';

const STEPS: readonly Step[] = ['source', 'candidates', 'passwords', 'group', 'summary'];

/** Sources whose saved passwords the core can read (the others keep them in the system keychain). */
export const PASSWORD_SOURCES: readonly ExternalSource[] = ['dbeaver'];

export interface DetectedSource {
  source: ExternalSource;
  found: boolean;
  path: string | null;
  count: number | null;
}

export interface Summary {
  imported: { id: string; name: string }[];
  skipped: { name: string; reason: string }[];
  /** Connections that will ask for a password when they connect. */
  needPassword: string[];
}

/** Whether a saved connection will ask for a password when it connects (spec 01 §4.7: 'ask', or nothing stored). */
function asksForPassword(config: ConnectionConfig): boolean {
  const stored = new Set(config.storedSecrets);
  if (Object.values(config.secretPolicy).includes('ask')) return true;
  if (config.engine !== 'sqlite' && !stored.has('dbPassword')) return true;
  return (config.ssh?.hops ?? []).some(
    (hop, i) => hop.auth === 'password' && !stored.has(`sshPassword:${i}`),
  );
}

/**
 * What the import did, in the user's terms. `items` are the candidates sent, in order; `saved` the connections as
 * stored afterwards, so names include " (imported)" and passwords reflect what was really stored.
 */
export function summarize(
  items: readonly ImportCandidate[],
  result: { imported: string[]; skipped: { key: string; reason: string }[] },
  saved: readonly ConnectionConfig[],
): Summary {
  const byId = new Map(saved.map((c) => [c.id, c]));
  const imported = result.imported.map((id) => ({ id, config: byId.get(id) }));
  return {
    imported: imported.map(({ id, config }) => ({ id, name: config?.name ?? id })),
    skipped: result.skipped.map((s) => ({
      name: items.find((c) => c.key === s.key)?.name ?? s.key,
      reason: s.reason,
    })),
    needPassword: imported.flatMap(({ config }) => (config && asksForPassword(config) ? [config.name] : [])),
  };
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function useImportWizard(core: CoreClient, options: { onImported?: () => Promise<void> } = {}) {
  const step = shallowRef<Step>('source');
  const sources = shallowRef<DetectedSource[]>([]);
  const busy = shallowRef(false);
  const error = shallowRef<string | null>(null);
  const source = shallowRef<ExternalSource | null>(null);
  const path = shallowRef<string | undefined>(undefined);
  const candidates = shallowRef<ImportCandidate[]>([]);
  const selected = ref<string[]>([]);
  const includePasswords = shallowRef(false);
  const groupId = shallowRef<string | null>(null);
  const summary = shallowRef<Summary | null>(null);

  const canImportPasswords = computed(() => source.value !== null && PASSWORD_SOURCES.includes(source.value));
  const canContinue = computed(() => step.value !== 'candidates' || selected.value.length > 0);

  async function run<T>(work: () => Promise<T>): Promise<T | undefined> {
    busy.value = true;
    error.value = null;
    try {
      return await work();
    } catch (e) {
      error.value = message(e);
      return undefined;
    } finally {
      busy.value = false;
    }
  }

  function reset(): void {
    step.value = 'source';
    source.value = null;
    path.value = undefined;
    candidates.value = [];
    selected.value = [];
    includePasswords.value = false;
    groupId.value = null;
    summary.value = null;
    error.value = null;
  }

  async function load(): Promise<void> {
    reset();
    await run(async () => {
      sources.value = (await core.connections.external.detect()).sources;
    });
  }

  /** Reads `chosen` (from `file`, or its default location) and moves to the candidate list. */
  async function choose(chosen: ExternalSource, file?: string): Promise<void> {
    const read = await run(() =>
      core.connections.external.read({
        source: chosen,
        ...(file === undefined ? {} : { path: file }),
        includeSecrets: false,
      }),
    );
    if (!read) return;
    source.value = chosen;
    path.value = file;
    candidates.value = read.candidates;
    selected.value = read.candidates.filter((c) => c.supported).map((c) => c.key);
    includePasswords.value = false;
    step.value = 'candidates';
  }

  function toggle(key: string): void {
    if (!candidates.value.some((c) => c.key === key && c.supported)) return;
    selected.value = selected.value.includes(key)
      ? selected.value.filter((k) => k !== key)
      : candidates.value.filter((c) => c.key === key || selected.value.includes(c.key)).map((c) => c.key);
  }

  function setIncludePasswords(on: boolean): void {
    includePasswords.value = on && canImportPasswords.value;
  }

  function setGroup(id: string | null): void {
    groupId.value = id;
  }

  const move = (delta: number): void => {
    const next = STEPS[STEPS.indexOf(step.value) + delta];
    if (next !== undefined && next !== 'summary') step.value = next;
  };

  function next(): void {
    if (canContinue.value) move(1);
  }

  function back(): void {
    error.value = null;
    move(-1);
  }

  async function runImport(): Promise<void> {
    const chosen = source.value;
    if (chosen === null) return;
    await run(async () => {
      let pool = candidates.value;
      // Re-read with secrets so the core holds them for the import; they never come back here.
      if (includePasswords.value && canImportPasswords.value)
        pool = (
          await core.connections.external.read({
            source: chosen,
            ...(path.value === undefined ? {} : { path: path.value }),
            includeSecrets: true,
          })
        ).candidates;
      const items = pool.filter((c) => selected.value.includes(c.key) && c.supported);
      const result = await core.connections.external.import({
        items: items.map(({ key, draft }) => ({ key, draft })),
        groupId: groupId.value,
      });
      const { connections } = await core.connections.list();
      summary.value = summarize(items, result, connections);
      step.value = 'summary';
      await options.onImported?.();
    });
  }

  return {
    step,
    sources,
    busy,
    error,
    source,
    candidates,
    selected,
    includePasswords,
    groupId,
    summary,
    canImportPasswords,
    canContinue,
    load,
    choose,
    toggle,
    setIncludePasswords,
    setGroup,
    next,
    back,
    runImport,
    reset,
  };
}

export type ImportWizard = ReturnType<typeof useImportWizard>;
