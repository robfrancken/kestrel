import { brand } from '@suite/brand';
import type { Site, SitesProjectSection, SitesRecipeState, SitesRecipeSuggestion } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';
import { useSitesStore } from './sites';

// The shown site's recipe (local sites design §4.3, §10.1): the project file's `sites` section as the core read it,
// what the next start must ask main's box, and, while the file has no section, the suggestion from the folder's files.
// A branch site's recipe is its main site's. Read again when the site or its Project's file changes.

/** Where Save to repository writes, relative to the Project folder. */
export const PROJECT_FILE = `.${brand.executableName}/project.json`;

export const useRecipeStore = defineStore('sites.manager.recipe', () => {
  const sites = useSitesStore();
  /** The site the state below belongs to. */
  const siteId = shallowRef<string | null>(null);
  const state = shallowRef<SitesRecipeState | null>(null);
  const suggestion = shallowRef<SitesRecipeSuggestion | null>(null);

  // A newer read wins over a slower older one (the user picked another site while it loaded).
  let asked = 0;
  async function load(id: string): Promise<void> {
    const ticket = (asked += 1);
    if (id !== siteId.value) {
      siteId.value = id;
      state.value = null;
      suggestion.value = null;
    }
    const read = await tryCore('sites.error.recipe', () => manager().core.sites.recipe.get({ siteId: id }));
    if (read !== undefined && ticket === asked) state.value = read;
  }

  /** The suggestion for a site whose file has no section yet: read once, and written nowhere until the user saves. */
  async function suggest(id: string): Promise<void> {
    if (id !== siteId.value || suggestion.value !== null) return;
    const found = await tryCore('sites.error.suggest', () =>
      manager().core.sites.recipe.suggest({ siteId: id }),
    );
    if (found !== undefined && id === siteId.value) suggestion.value = found;
  }

  /**
   * Writes the `sites` key of the site's Project file. A Project without a project file asks to write one first (as the
   * deploy applet's Recipe tab does). True once saved.
   */
  async function save(site: Site, section: SitesProjectSection): Promise<boolean> {
    const ctx = manager();
    const write = () => ctx.core.sites.recipe.save({ siteId: site.id, section });
    let noFile = false;
    let saved = await tryCore(
      'sites.error.saveRecipe',
      write,
      (error) => (noFile = error.data?.['reason'] === 'noProjectFile'),
    );
    const projectId = site.projectId;
    if (noFile && projectId !== null) {
      const confirmed = await ctx.dialogs.confirm({
        title: ctx.i18n.t('sites.recipe.noFile.title'),
        message: ctx.i18n.t('sites.recipe.noFile.message', { file: PROJECT_FILE }),
        confirmLabel: ctx.i18n.t('sites.recipe.noFile.confirm'),
      });
      if (!confirmed) return false;
      const written = await tryCore('sites.error.writeFile', () =>
        ctx.core.projects.writeFile({ projectId }),
      );
      if (written) saved = await tryCore('sites.error.saveRecipe', write);
    }
    if (!saved) return false;
    ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('sites.recipe.saved', { file: PROJECT_FILE }) });
    await load(site.id);
    return true;
  }

  function listen(ctx: FeatureContext): () => void {
    const reload = (): void => {
      if (siteId.value !== null) void load(siteId.value);
    };
    const offs = [
      ctx.core.on('sites.changed', ({ siteId: changed, reason }) => {
        if (changed === siteId.value && reason === 'updated') reload();
      }),
      ctx.core.on('projects.changed', ({ projectId }) => {
        if (sites.byId(siteId.value)?.projectId === projectId) reload();
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return { siteId, state, suggestion, load, suggest, save, listen };
});
