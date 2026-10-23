import type { Site } from '@suite/contracts';
import {
  DatabaseBackup,
  ExternalLink,
  FileCode,
  FolderOpen,
  GitBranch,
  Globe,
  Play,
  Plus,
  RotateCw,
  ScrollText,
  Trash2,
} from '@lucide/vue';

import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { useBranchStore } from '../stores/branch';
import { useHealthStore } from '../stores/health';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import { prefill, type RunBranchPayload } from './branch';
import { manager } from './context';
import { browserUrl } from './health';
import { isActive } from './view';

// The manager's commands (local sites design §11.3) and its hand-offs (§4.6). Every key is the applet's own:
// commands are active only while the sites applet is on screen (spec 03 §7.1), so ⌘N, ⌘R and ⇧⌘L don't clash with the
// database applet's.

const shown = (): Site | null => useManagerUiStore().shown;

/** Start site when nothing of it runs, else Stop. */
export async function toggleSite(site: Site): Promise<void> {
  const sites = useSitesStore();
  if (isActive(site.runtime.state)) await sites.stop(site.id);
  else await sites.start(site.id);
}

/**
 * Opens the site's `*.localhost` URL, or its direct loopback one where this computer doesn't resolve `*.localhost`
 * (§7.2), or when the router's URL is refused (port 80 has no explicit port, which main won't open).
 */
export function openInBrowser(site: Site): void {
  const url = browserUrl(site, useHealthStore().localhostBroken);
  if (url === null) return;
  const { platform } = manager();
  const direct = site.directUrl;
  void platform
    .openExternal(url)
    .catch(() => (direct !== null && direct !== url ? platform.openExternal(direct) : undefined))
    .catch(() => undefined);
}

/** The Run branch dialog for a branch of the site's Project, with an empty ref field. */
export function runBranchOf(site: Site): void {
  if (site.projectId === null) return;
  useBranchStore().openCreate({
    projectId: site.projectId,
    environmentKey: site.environmentKey,
    text: '',
    handed: null,
    pullRequest: null,
    database: 'seed',
  });
}

/** sites.runBranch: the dialog pre-filled from the hand-off; without a Project there is no branch to run. */
function runBranch(args: HandoffArgs<RunBranchPayload>): void {
  const form = prefill(args, useSitesStore().projectId);
  if (form !== null) {
    useBranchStore().openCreate(form);
    return;
  }
  const ctx = manager();
  ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('sites.branch.error.noProject') });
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
    {
      // Workflow 7: `review`'s Run locally, or a link. Opens the Run branch dialog pre-filled with the branch, its ref
      // and the pull request, and asks for the plan, which reads only; nothing runs until the user presses Run branch.
      id: 'sites.runBranch',
      title: 'sites.command.runBranch',
      category: 'sites.category',
      icon: GitBranch,
      palette: false,
      handoff: {
        kinds: [],
        describe: (payload, t) =>
          t('sites.handoff.runBranch', { branch: (payload as RunBranchPayload).branch }),
      },
      run: (args) => runBranch(args as HandoffArgs<RunBranchPayload>),
    },
    {
      // The shown branch site's remove plan (§9.2): the git branch itself stays.
      id: 'sites.removeBranch',
      title: 'sites.command.removeBranch',
      category: 'sites.category',
      icon: Trash2,
      when: () => (shown()?.branch ?? null) !== null,
      run: () => {
        const site = shown();
        if (site?.branch) useBranchStore().openSite('remove', site.id);
      },
    },
    {
      // Workflow 7: `review`'s Reset to clean state, for the branch site a run returned. Destructive, so never from a
      // link; the dialog shows the reset's plan and the core asks its confirmation.
      id: 'sites.resetBranchDatabase',
      title: 'sites.command.resetBranchDatabase',
      category: 'sites.category',
      icon: DatabaseBackup,
      palette: false,
      handoff: { kinds: [] },
      run: (args) => {
        const { siteId } = (args as HandoffArgs<{ siteId: string }>).payload;
        useManagerUiStore().select(siteId);
        useBranchStore().openSite('resetDatabase', siteId);
      },
    },
  ];
}
