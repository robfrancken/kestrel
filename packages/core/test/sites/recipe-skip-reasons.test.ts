import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { SKIP_REASONS, skippedEntry } from '#core/applets/sites/recipe/import/source';

// #272: a suggestion's skipped entries are `<what>: <reason code>`, and the Recipe tab says each reason in words. Every
// code an importer can skip something for has its sentence in the app's locale, so the tab never shows a raw code.

const LOCALE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../app/src/applets/sites/features/manager/locales/en.json',
);

describe('the importers’ skip reasons', () => {
  it('each have a sentence in the Recipe tab’s locale', () => {
    const catalog = JSON.parse(readFileSync(LOCALE, 'utf8')) as {
      sites: { recipe: { skipReason: Record<string, string> } };
    };
    const sentences = catalog.sites.recipe.skipReason;
    for (const reason of SKIP_REASONS) expect(sentences[reason], `skipReason.${reason}`).toBeTruthy();
    expect(Object.keys(sentences).sort()).toEqual([...SKIP_REASONS].sort());
  });

  it('are written as `<what>: <reason code>`', () => {
    expect(skippedEntry('scripts.setup.migrate', 'runStep')).toBe('scripts.setup.migrate: runStep');
  });
});
