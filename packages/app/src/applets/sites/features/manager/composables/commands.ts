import type { Site } from '@suite/contracts';
import { ExternalLink, FileCode, FolderOpen, Globe, Play, Plus, RotateCw, ScrollText } from '@lucide/vue';

import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import { manager } from './context';
import { isActive } from './view';

// The manager's commands (local sites design §11.3) and its Phase 1 hand-offs (§4.6). Every key is the applet's own:
// commands are active only while the sites applet is on screen (spec 03 §7.1), so ⌘N, ⌘R and ⇧⌘L don't clash with the
// database applet's.

const shown = (): Site | null => useManagerUiStore().shown;

/** Start site when nothing of it runs, else Stop. */
export async function toggleSite(site: Site): Promise<void> {
  const sites = useSitesStore();
  if (isActive(site.runtime.state)) await sites.stop(site.id);
  else await sites.start(site.id);
}

export function openInBrowser(site: Site): void {
  const url = site.url;
  if (url !== null)
    void manager()
      .platform.openExternal(url)
      .catch(() => undefined);
}

export function managerCommands(): CommandDefinition<unknown>[] {
  return [
    {
      id: 'sites.add',
      title: 'sites.command.add',
      category: 'sites.category',
      icon: Plus,
      keybinding: { key: 'Mod+N' },
      run: () => useManagerUiStore().openAdd(),
    },
    {
      id: 'sites.toggle',
      title: 'sites.command.toggle',
      category: 'sites.category',
      icon: Play,
      keybinding: { key: 'Mod+Enter' },
      when: () => shown() !== null,
      run: async () => {
        const site = shown();
        if (site) await toggleSite(site);
      },
    },
    {
      id: 'sites.restart',
      title: 'sites.command.restart',
      category: 'sites.category',
      icon: RotateCw,
      keybinding: { key: 'Mod+R' },
      when: () => shown() !== null,
      run: async () => {
        const site = shown();
        if (site) await useSitesStore().restart(site.id);
      },
    },
    {
      id: 'sites.openInBrowser',
      title: 'sites.command.openInBrowser',
      category: 'sites.category',
      icon: ExternalLink,
      keybinding: { key: 'Mod+O' },
      when: () => (shown()?.url ?? null) !== null,
      run: () => {
        const site = shown();
        if (site) openInBrowser(site);
      },
    },
    {
      id: 'sites.showLogs',
      title: 'sites.command.showLogs',
      category: 'sites.category',
      icon: ScrollText,
      keybinding: { key: 'Mod+Shift+L' },
      when: () => shown() !== null,
      run: () => {
        const ui = useManagerUiStore();
        if (ui.shownId !== null) ui.select(ui.shownId, 'logs');
      },
    },
    {
      id: 'sites.openInEditor',
      title: 'sites.command.openInEditor',
      category: 'sites.category',
      icon: FileCode,
      when: (context) => shown() !== null && context.commandExists('shell.openInEditor'),
      run: async () => {
        const site = shown();
        if (site === null) return;
        await manager().commands.execute('shell.openInEditor', {
          ...(site.projectId === null ? {} : { projectId: site.projectId }),
          payload: { path: site.rootPath },
        });
      },
    },
    {
      // A Project overview's sites/site link, or the branch site a run returned (§4.6): its view.
      id: 'sites.openSite',
      title: 'sites.command.openSite',
      category: 'sites.category',
      icon: Globe,
      palette: false,
      handoff: {
        kinds: [{ applet: 'sites', kind: 'site' }],
        describe: (_payload, t) => t('sites.handoff.openSite'),
      },
      run: (args) => {
        const { targetId } = args as HandoffArgs;
        if (targetId !== undefined) useManagerUiStore().select(targetId);
      },
    },
    {
      // Workflow 5: a folder from a Project's detection, never from a link (it is a local path). Opens Add site with
      // it; nothing is added until the user presses Add site.
      id: 'sites.openProject',
      title: 'sites.command.openProject',
      category: 'sites.category',
      icon: FolderOpen,
      palette: false,
      handoff: { kinds: [] },
      run: (args) =>
        useManagerUiStore().openAdd((args as HandoffArgs<{ rootPath: string }>).payload.rootPath),
    },
  ];
}
