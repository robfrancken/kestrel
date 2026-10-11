import type { SecretKey, SecretPolicy } from '@suite/contracts';
import { inject, provide, reactive, type InjectionKey } from 'vue';

// Typed secrets (WP 1.11, Review Focus 1). Values live only in this bag's private Map, which belongs to one open
// form: never in a Pinia store, the DOM's attributes, logs or toasts. The reactive `status` says what the user did
// to each secret, never what they typed. `toDraft` builds `ConnectionDraft.secrets`; `reset` forgets everything.

export type SecretStatus = 'typed' | 'cleared';

export interface SecretBag {
  readonly status: Readonly<Partial<Record<SecretKey, SecretStatus>>>;
  /** A counter that changes when typed values are forgotten, so inputs re-render empty. */
  readonly generation: { value: number };
  set(key: SecretKey, value: string): void;
  clear(key: SecretKey): void;
  /** Undo a clear or a typed value: back to whatever is stored. */
  forget(key: SecretKey): void;
  /** After hops move: `order[newIndex]` is the hop's old index (-1 for a new hop). */
  remap(order: number[]): void;
  /**
   * What to send: typed values (unless the policy is "ask"), null for cleared secrets and for stored ones that no
   * longer apply. Untouched stored secrets are left out, so the core keeps them.
   */
  toDraft(options: {
    stored: readonly SecretKey[];
    policyOf: (key: SecretKey) => SecretPolicy;
    /** Whether a stored secret still belongs to the same hop (hops can move). */
    stillValid: (key: SecretKey) => boolean;
  }): Partial<Record<SecretKey, string | null>>;
  /** Only for connections.test: the typed values, sent with the draft. */
  typed(): Partial<Record<SecretKey, string>>;
  reset(): void;
}

const HOP_KEY = /^(sshPassword|sshPassphrase):(\d+)$/;

/** The hop a secret belongs to, or null for the database password. */
export function hopOf(key: SecretKey): number | null {
  const match = HOP_KEY.exec(key);
  return match ? Number(match[2]) : null;
}

export function withHop(key: SecretKey, hop: number): SecretKey {
  const match = HOP_KEY.exec(key);
  return match ? (`${match[1]}:${hop}` as SecretKey) : key;
}

export function createSecretBag(): SecretBag {
  const values = new Map<SecretKey, string>();
  const status = reactive<Partial<Record<SecretKey, SecretStatus>>>({});
  const generation = reactive({ value: 0 });
  const drop = (key: SecretKey): void => {
    values.delete(key);
    delete status[key];
  };
  return {
    status,
    generation,
    set(key, value) {
      if (value === '') return drop(key);
      values.set(key, value);
      status[key] = 'typed';
    },
    clear(key) {
      values.delete(key);
      status[key] = 'cleared';
      generation.value++;
    },
    forget(key) {
      drop(key);
      generation.value++;
    },
    remap(order) {
      const entries = Object.entries(status) as [SecretKey, SecretStatus][];
      const moved = entries.map(([key, state]) => ({ key, state, value: values.get(key) }));
      for (const { key } of moved) drop(key);
      for (const { key, state, value } of moved) {
        const hop = hopOf(key);
        const to = hop === null ? -2 : order.indexOf(hop);
        if (to === -1) continue;
        const next = hop === null ? key : withHop(key, to);
        if (value !== undefined) values.set(next, value);
        status[next] = state;
      }
      generation.value++;
    },
    toDraft({ stored, policyOf, stillValid }) {
      const out: Partial<Record<SecretKey, string | null>> = {};
      for (const [key, value] of values) if (policyOf(key) !== 'ask') out[key] = value;
      for (const [key, state] of Object.entries(status) as [SecretKey, SecretStatus][])
        if (state === 'cleared') out[key] = null;
      for (const key of stored)
        if (!(key in out) && (!stillValid(key) || policyOf(key) === 'ask')) out[key] = null;
      return out;
    },
    typed: () => Object.fromEntries(values),
    reset() {
      values.clear();
      for (const key of Object.keys(status) as SecretKey[]) delete status[key];
      generation.value++;
    },
  };
}

const BAG: InjectionKey<SecretBag> = Symbol('connections.secrets');

export const provideSecretBag = (bag: SecretBag): void => provide(BAG, bag);

export function useSecretBag(): SecretBag {
  const bag = inject(BAG, null);
  if (!bag) throw new Error('SecretField is used outside the connection form');
  return bag;
}
