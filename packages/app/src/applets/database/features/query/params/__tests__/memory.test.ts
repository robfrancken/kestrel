import { flushPromises } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PAYLOAD,
  type QueryTabPayload,
} from '#app/applets/database/features/query/composables/tab-controller';
import { CONNECTION_KEYS_MAX, createConnectionParamValues, createParamMemory, TAB_KEYS_MAX } from '../memory';
import type { ParamDraft } from '../values';

// Remembered values (WP 5.13, plan §2.4): per tab in its payload, per connection in uiState, and secret-looking or
// very long ones in memory only.

const draft = (text: string): ParamDraft => ({ text, type: 'auto', isNull: false });

function setup(stored: Record<string, unknown> = {}) {
  const uiState = new Map<string, unknown>(Object.entries(stored));
  const connection = createConnectionParamValues({
    get: (key) => Promise.resolve(uiState.get(key) ?? null),
    set: (key, value) => {
      uiState.set(key, value);
      return Promise.resolve();
    },
  });
  const tab = () => {
    let payload: QueryTabPayload = { ...DEFAULT_PAYLOAD };
    const memory = createParamMemory({
      connectionId: 'c1',
      payload: () => payload,
      patchPayload: (patch) => {
        payload = { ...payload, ...patch };
      },
      connection,
    });
    return { memory, payload: () => payload };
  };
  return { ...tab(), tab, uiState };
}

describe('createParamMemory', () => {
  it('remembers per tab and per connection', async () => {
    const { memory, payload, uiState } = setup();
    memory.remember({ id: draft('7') });
    expect(memory.recall('id')).toEqual(draft('7'));
    expect(payload().params).toEqual({ id: draft('7') });
    await flushPromises();
    expect(uiState.get('query.params:c1')).toEqual({ id: draft('7') });
  });

  it('falls back to the connection’s last values, and the tab wins over them', async () => {
    const { memory } = setup({ 'query.params:c1': { id: draft('1'), other: draft('x') } });
    await flushPromises();
    expect(memory.recall('other')).toEqual(draft('x'));
    memory.remember({ id: draft('2') });
    expect(memory.recall('id')).toEqual(draft('2'));
  });

  it('keeps a secret-looking key in memory only', async () => {
    const { memory, payload, uiState } = setup();
    memory.remember({ password: draft('hunter2'), api_token: draft('abc'), id: draft('1') });
    await flushPromises();
    expect(memory.recall('password')).toEqual(draft('hunter2'));
    expect(JSON.stringify(payload())).not.toContain('hunter2');
    expect(JSON.stringify([...uiState.values()])).not.toContain('hunter2');
    expect(JSON.stringify([...uiState.values()])).not.toContain('abc');
    expect(payload().params).toEqual({ id: draft('1') });
  });

  it('keeps a value over 4096 characters in memory only', async () => {
    const { memory, payload } = setup();
    memory.remember({ note: draft('x'.repeat(4097)) });
    await flushPromises();
    expect(memory.recall('note')?.text).toHaveLength(4097);
    expect(payload().params).toEqual({});
  });

  it(`keeps the last ${TAB_KEYS_MAX} keys per tab and ${CONNECTION_KEYS_MAX} per connection`, async () => {
    const { memory, payload, uiState } = setup();
    for (let i = 0; i < CONNECTION_KEYS_MAX + 10; i++) memory.remember({ [`k${i}`]: draft(String(i)) });
    await flushPromises();
    const tabKeys = Object.keys(payload().params ?? {});
    expect(tabKeys).toHaveLength(TAB_KEYS_MAX);
    expect(tabKeys.at(-1)).toBe(`k${CONNECTION_KEYS_MAX + 9}`);
    expect(Object.keys(uiState.get('query.params:c1') as object)).toHaveLength(CONNECTION_KEYS_MAX);
  });

  it('a second tab sees the connection’s values at once, before uiState answers', () => {
    const { memory, tab } = setup();
    memory.remember({ id: draft('7') });
    expect(tab().memory.recall('id')).toEqual(draft('7'));
  });

  it('seeds the tab only, not the connection', async () => {
    const { memory, uiState } = setup();
    memory.seed({ '1': draft('42') });
    await flushPromises();
    expect(memory.recall('1')).toEqual(draft('42'));
    expect(uiState.get('query.params:c1')).toBeUndefined();
  });

  it('ignores stored values that are not drafts', async () => {
    const { memory } = setup({ 'query.params:c1': { id: 'oops', ok: draft('1'), bad: { text: 1 } } });
    await flushPromises();
    expect(memory.recall('id')).toBeUndefined();
    expect(memory.recall('bad')).toBeUndefined();
    expect(memory.recall('ok')).toEqual(draft('1'));
  });
});
