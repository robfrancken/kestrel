import { toSuiteError, type SchemaDiff, type SuiteError } from '@suite/contracts';
import { reactive } from 'vue';

import { plain } from '#app/shell/stores/workspace';
import type { CoreClient, FeatureContext } from '#app/shell/types';
import { DEFAULT_OPTIONS, type SchemaDiffPayload, type ScriptFormat } from '../types';
import { saveScript } from './save';
import { initialSelection } from './tree-model';

// One Schema diff tab's live state and actions (WP 5.12 §2.7): the diff the last compare returned, the checked
// items, the script for them (written again a moment after the selection or format changes), and apply with its
// review, the gate's confirmation and its errors. The tab's scopes and options live in its payload; the diff
// itself is never saved.

export type ScriptResult = Awaited<ReturnType<CoreClient['diff']['script']>>;

export interface SessionState {
  comparing: boolean;
  diff: SchemaDiff | null;
  checked: Set<string>;
  focusedId: string | null;
  filter: string;
  format: ScriptFormat;
  script: ScriptResult | null;
  /** The SQL the review shows: what Apply runs, whatever format the script pane shows. */
  reviewScript: ScriptResult | null;
  scripting: boolean;
  /** A compare or script that failed. */
  error: SuiteError | null;
  /** The held diff no longer matches the target, or is gone: compare again. */
  banner: 'targetChanged' | 'diffExpired' | null;
  /** An apply that failed, with how many statements stayed applied when the core says. */
  applyError: { error: SuiteError; executed: number | null } | null;
  reviewing: boolean;
  applying: boolean;
}

export interface DiffSession {
  readonly state: SessionState;
  payload(): SchemaDiffPayload;
  update(patch: Partial<SchemaDiffPayload>): void;
  compare(): Promise<void>;
  setChecked(next: Set<string>): void;
  setFormat(format: ScriptFormat): void;
  focus(id: string | null): void;
  review(): Promise<void>;
  closeReview(): void;
  apply(): Promise<void>;
  copy(): Promise<void>;
  save(): Promise<void>;
  openInQuery(): Promise<void>;
  swap(): Promise<void>;
  dispose(): void;
}

/** How long the selection must stay still before the script is written again. */
const RESCRIPT_MS = 150;

const BANNERS = new Set(['targetChanged', 'diffExpired']);

export function createSession(
  ctx: FeatureContext,
  tabId: string,
  read: () => Partial<SchemaDiffPayload>,
): DiffSession {
  const state = reactive<SessionState>({
    comparing: false,
    diff: null,
    checked: new Set(),
    focusedId: null,
    filter: '',
    format: 'sql',
    script: null,
    reviewScript: null,
    scripting: false,
    error: null,
    banner: null,
    applyError: null,
    reviewing: false,
    applying: false,
  });
  const t = (key: string, params?: Record<string, unknown>) => ctx.i18n.t(key, params);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  const payload = (): SchemaDiffPayload => {
    const current = read() as SchemaDiffPayload;
    return { ...current, options: { ...DEFAULT_OPTIONS, ...current.options } };
  };
  /** The checked items' ids, in the diff's order. */
  const selection = (): string[] =>
    state.diff?.items.filter((i) => state.checked.has(i.id)).map((i) => i.id) ?? [];
  /** The items the open review's SQL was written for: Apply runs exactly those. */
  let reviewed: string[] = [];

  /** Forgets the last result: it compared other scopes. */
  function reset(): void {
    generation += 1;
    Object.assign(state, {
      diff: null,
      script: null,
      error: null,
      banner: null,
      applyError: null,
      focusedId: null,
    });
  }

  function failed(error: SuiteError): void {
    const reason = error.data?.['reason'];
    if (typeof reason === 'string' && BANNERS.has(reason)) state.banner = reason as SessionState['banner'];
    else state.error = error;
  }

  async function rescriptNow(): Promise<void> {
    const diff = state.diff;
    const ids = selection();
    const mine = ++generation;
    if (diff === null || ids.length === 0) {
      state.script = null;
      return;
    }
    state.scripting = true;
    try {
      const script = await ctx.core.diff.script({
        diffId: diff.diffId,
        selection: ids,
        format: state.format,
      });
      if (mine === generation) state.script = script;
    } catch (cause) {
      if (mine === generation) failed(toSuiteError(cause));
    } finally {
      if (mine === generation) state.scripting = false;
    }
  }

  function rescript(): void {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void rescriptNow();
    }, RESCRIPT_MS);
  }

  async function compare(): Promise<void> {
    const { source, target, options } = payload();
    reset();
    state.comparing = true;
    try {
      const diff = await ctx.core.diff.compare(plain({ source, target, options }));
      state.diff = diff;
      state.checked = initialSelection(diff.items);
      state.focusedId = diff.items[0]?.id ?? null;
      await rescriptNow();
    } catch (cause) {
      failed(toSuiteError(cause));
    } finally {
      state.comparing = false;
    }
  }

  async function apply(): Promise<void> {
    const diff = state.diff;
    const ids = reviewed;
    if (diff === null || ids.length === 0) return;
    const call = (confirmationToken?: string) =>
      ctx.core.diff.apply({
        diffId: diff.diffId,
        selection: ids,
        ...(confirmationToken === undefined ? {} : { confirmationToken }),
      });
    state.applying = true;
    state.applyError = null;
    try {
      let result = await call();
      if (result.status === 'needsConfirmation') {
        const confirmed = await ctx.services
          .get('executionConfirm')
          .confirm({ ...result, origin: 'structure' });
        if (!confirmed) return;
        result = await call(result.token);
        if (result.status === 'needsConfirmation') return;
      }
      state.reviewing = false;
      ctx.toasts.show({ kind: 'success', title: t('schemaDiff.applied', { count: result.executed }) });
      // What is left to do, usually nothing.
      await compare();
    } catch (cause) {
      const error = toSuiteError(cause);
      state.reviewing = false;
      const reason = error.data?.['reason'];
      if (typeof reason === 'string' && BANNERS.has(reason)) state.banner = reason as SessionState['banner'];
      else {
        const executed = error.data?.['executedStatements'];
        state.applyError = { error, executed: typeof executed === 'number' ? executed : null };
      }
    } finally {
      state.applying = false;
      state.reviewing = state.reviewing && state.applyError === null && state.banner === null;
    }
  }

  function update(patch: Partial<SchemaDiffPayload>): void {
    if (patch.source !== undefined || patch.target !== undefined) reset();
    ctx.tabs.update(tabId, { payload: plain({ ...payload(), ...patch }) });
  }

  return {
    state,
    payload,
    update,
    compare,
    setChecked(next) {
      state.checked = next;
      rescript();
    },
    setFormat(format) {
      state.format = format;
      rescript();
    },
    focus(id) {
      state.focusedId = id;
    },
    async review() {
      const diff = state.diff;
      const ids = selection();
      if (diff === null || ids.length === 0) return;
      // Written afresh for the selection as it is now: the pane's script can lag behind it (the debounce, a request in
      // flight). Always SQL: a Laravel migration is only what the user copies, and the core applies the SQL.
      try {
        const script = await ctx.core.diff.script({ diffId: diff.diffId, selection: ids, format: 'sql' });
        if (script.statements.length === 0) return;
        reviewed = ids;
        state.reviewScript = script;
        state.reviewing = true;
      } catch (cause) {
        failed(toSuiteError(cause));
      }
    },
    closeReview() {
      if (!state.applying) state.reviewing = false;
    },
    apply,
    async copy() {
      if (!state.script) return;
      await ctx.platform.clipboard.writeText(state.script.text);
      ctx.toasts.show({ kind: 'success', title: t('schemaDiff.script.copied') });
    },
    async save() {
      if (state.script) await saveScript(ctx, state.script.text, state.format);
    },
    async openInQuery() {
      if (!state.script || state.format !== 'sql' || !ctx.commands.exists('query.newTab')) return;
      await ctx.commands.execute('query.newTab', {
        sql: state.script.text,
        connectionId: payload().target.connectionId,
      });
    },
    async swap() {
      const { source, target } = payload();
      // Within one connection the tab swaps in place; otherwise the other side's connection gets its own tab.
      if (source.connectionId === target.connectionId) update({ source: target, target: source });
      else await ctx.commands.execute('schemaDiff.open', { source: target, target: source });
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      generation += 1;
    },
  };
}
