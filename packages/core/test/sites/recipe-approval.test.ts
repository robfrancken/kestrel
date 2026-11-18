import { describe, expect, it } from 'vitest';

import type { ProcessTemplate } from '#core/applets/sites/detect';
import {
  ensureRecipeApproved,
  recipeApproval,
  recipeHash,
  recipeLines,
  recipeProcessLines,
} from '#core/applets/sites/recipe/approval';
import { layeredTemplates } from '#core/applets/sites/recipe/layers';
import { createMemoryStore } from '#core/store/memory';
import { fakeMain } from '../runtime/fakes';

// Local sites design §10.1 and D8 (WP 13.8): a site's commands from the project file and the user's own settings run
// only after main's "Run a program?" box approved that exact list, once, for the main site; any change asks again
// (a `git pull` that edits the recipe). Detected commands never ask. The box says where the lines run (2.37.0): a main
// site's own folder (`siteRecipe`), or its branch checkouts (`siteCommand`), each approved apart.

const key = { name: 'shop', program: '/code/shop', branch: false };
const branchKey = { ...key, branch: true };
const detected: ProcessTemplate[] = [
  {
    key: 'web',
    argv: ['{php}', 'artisan', 'serve'],
    enabled: true,
    takesPort: true,
    readiness: 'port',
    readyWithinMs: 30_000,
    env: {},
  },
];
const section = {
  processes: {
    worker: { run: ['node', '-e', 'setInterval(() => {}, 1000)'] },
    horizon: { run: ['{php}', 'artisan', 'horizon'], start: 'manual' as const },
  },
};

describe('the recipe’s command lines', () => {
  it('list the recipe’s and the user’s own processes, by key, exact and unambiguous; never detected ones', () => {
    expect(recipeLines(layeredTemplates(detected, null, {}), null)).toEqual([]);
    const lines = recipeLines(layeredTemplates(detected, section, {}), section);
    expect(lines).toEqual([
      "horizon: '{php}' artisan horizon",
      "worker: node -e 'setInterval(() => {}, 1000)'",
    ]);
    expect(recipeProcessLines(section)).toEqual(lines);
    expect(recipeProcessLines(null)).toEqual([]);
  });

  it('end with the personas’ login command, so approving the recipe lets a persona sign in (review plan §3.6)', () => {
    const withPersonas = {
      ...section,
      personas: {
        list: [{ id: 'admin', label: 'Admin' }],
        login: ['{php}', 'artisan', 'dev:login', '{persona}'],
      },
    };
    const lines = recipeLines(layeredTemplates(detected, withPersonas, {}), withPersonas);
    expect(lines.at(-1)).toBe("personas: '{php}' artisan dev:login '{persona}'");
    expect(recipeProcessLines(withPersonas)).toEqual(lines);
    expect(recipeLines(layeredTemplates(detected, null, {}), { personas: withPersonas.personas })).toEqual([
      "personas: '{php}' artisan dev:login '{persona}'",
    ]);
  });
});

describe('the recipe’s approval', () => {
  it('is needed once per exact list, asked once, and asked again after any change', async () => {
    const store = createMemoryStore();
    const main = fakeMain();
    const deps = { store, main: main.main };
    const lines = recipeProcessLines(section);
    expect(recipeApproval([], key, store)).toBe('notNeeded');
    expect(recipeApproval(lines, key, store)).toBe('needed');
    await ensureRecipeApproved(lines, key, { windowId: 'w1' }, deps);
    await ensureRecipeApproved(lines, key, { windowId: 'w1' }, deps);
    expect(main.programs).toEqual([
      { windowId: 'w1', use: 'siteRecipe', name: 'shop', program: '/code/shop', args: lines },
    ]);
    expect(recipeApproval(lines, key, store)).toBe('approved');
    const pulled = [...lines.slice(0, 1), "worker: node -e 'process.exit(1)'"];
    expect(recipeApproval(pulled, key, store)).toBe('needed');
    await ensureRecipeApproved(pulled, key, { windowId: 'w1' }, deps);
    expect(main.programs).toHaveLength(2);
  });

  it('words a branch site’s lines as branch checkouts, approved apart from the main site’s own', async () => {
    const store = createMemoryStore();
    const main = fakeMain();
    const deps = { store, main: main.main };
    const lines = recipeProcessLines(section);
    await ensureRecipeApproved(lines, key, { windowId: 'w1' }, deps);
    // The main site's approval said "in its folder": the branch checkouts still ask.
    expect(recipeApproval(lines, branchKey, store)).toBe('needed');
    await ensureRecipeApproved(lines, branchKey, { windowId: 'w1' }, deps);
    expect(main.programs.map((program) => program.use)).toEqual(['siteRecipe', 'siteCommand']);
    expect(recipeApproval(lines, branchKey, store)).toBe('approved');
    expect(recipeHash(lines, branchKey)).not.toBe(recipeHash(lines, key));
  });

  it('asks nothing for an empty list, and refuses PROMPT_CANCELLED when declined', async () => {
    const store = createMemoryStore();
    const main = fakeMain({ confirmProgram: false });
    await ensureRecipeApproved([], key, { windowId: null }, { store, main: main.main });
    expect(main.programs).toHaveLength(0);
    await expect(
      ensureRecipeApproved(recipeProcessLines(section), key, { windowId: null }, { store, main: main.main }),
    ).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(recipeApproval(recipeProcessLines(section), key, store)).toBe('needed');
  });
});
