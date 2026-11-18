import { describe, expect, it, vi } from 'vitest';

import { createTabParams } from '../asker';
import type { ParamMemory } from '../memory';
import { createParamsPrompt } from '../prompt';
import type { ParamDraft } from '../values';

// Asking for the values before a run (WP 5.13, plan §2.3).

const STYLES = ['colonName', 'dollarNumber', 'questionMark', 'dollarBrace'] as const;

function setup() {
  const remembered = new Map<string, ParamDraft>();
  const remember = vi.fn((drafts: Record<string, ParamDraft>) => {
    for (const [key, value] of Object.entries(drafts)) remembered.set(key, value);
  });
  const memory: ParamMemory = { recall: (key) => remembered.get(key), remember, seed: vi.fn() };
  const prompt = createParamsPrompt();
  const params = createTabParams({
    prompt,
    memory,
    styles: () => STYLES,
    dialect: () => 'postgres',
    tooMany: (count) => new Error(`too many: ${count}`),
  });
  return { params, prompt, remember, remembered };
}

describe('createTabParams', () => {
  it('asks nothing for a statement without parameters', async () => {
    const { params, prompt } = setup();
    await expect(params.ask("SELECT ':x', data ? 'k'")).resolves.toBeUndefined();
    expect(prompt.pending.value).toBeNull();
  });

  it('asks with the rows, prefilled, and sends the typed values', async () => {
    const { params, prompt, remember, remembered } = setup();
    remembered.set('id', { text: '7', type: 'auto', isNull: false });
    const asked = params.ask('SELECT :id, :name');
    const request = prompt.pending.value;
    expect(request?.fields.map((f) => [f.key, f.draft.text])).toEqual([
      ['id', '7'],
      ['name', ''],
    ]);
    const drafts = {
      id: { text: '7', type: 'auto', isNull: false },
      name: { text: 'Ada', type: 'text', isNull: false },
    } satisfies Record<string, ParamDraft>;
    prompt.answer(drafts);
    await expect(asked).resolves.toEqual({ id: 7, name: 'Ada' });
    expect(remember).toHaveBeenCalledWith(drafts);
  });

  it('a cancelled dialog answers null and remembers nothing', async () => {
    const { params, prompt, remember } = setup();
    const asked = params.ask('SELECT :id');
    prompt.answer(null);
    await expect(asked).resolves.toBeNull();
    expect(remember).not.toHaveBeenCalled();
  });

  it('refuses more than 200 keys without asking', async () => {
    const { params, prompt } = setup();
    const sql = `SELECT ${Array.from({ length: 201 }, (_, i) => `:k${i}`).join(', ')}`;
    await expect(params.ask(sql)).rejects.toThrow('too many: 201');
    expect(prompt.pending.value).toBeNull();
  });

  it('finds the parameters of a text in the enabled styles', () => {
    const { params } = setup();
    expect(params.find('SELECT :a, $1').map((p) => p.text)).toEqual([':a', '$1']);
  });
});
