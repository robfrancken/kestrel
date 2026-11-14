import type { HandoffEnvelope, ImagePlanRequest, Site, SiteViewTab } from '@suite/contracts';
import {
  Container,
  Database,
  DatabaseBackup,
  ExternalLink,
  FileCode,
  FolderOpen,
  GitBranch,
  GitCompare,
  Globe,
  History,
  Play,
  Plus,
  RotateCw,
  ScrollText,
  SquareTerminal,
  Trash2,
} from '@lucide/vue';

import { gate } from '#app/shell/gate';
import type { CommandDefinition, ContextKeys, HandoffArgs } from '#app/shell/types';
import { useBranchStore } from '../stores/branch';
import { useHealthStore } from '../stores/health';
import { useImageRunStore } from '../stores/image-run';
import { useParityStore } from '../stores/parity';
import { useRequestsStore } from '../stores/requests';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import { parseRef, prefill, type CreateForm, type RunBranchPayload } from './branch';
import { manager, tryCore } from './context';
import { openDatabaseHandoff, runsHandoff, tinkerHandoff, type Handoff } from './handoffs';
import { browserUrl } from './health';
import { isActive, linkedSite } from './view';

// The manager's commands (local sites design §11.3), its hand-offs (§4.6), the hand-offs it calls from the site view,
// and the palette verbs (§10.5). Every key is the applet's own: commands are active only while the sites applet is on
// screen (spec 03 §7.1), so ⌘N, ⌘R and ⇧⌘L don't clash with the database applet's.

const shown = (): Site | null => useManagerUiStore().shown;
const hasSite = (): boolean => shown() !== null;
/** The shown site runs, wholly or in part. */
const running = (): boolean => {
  const state = shown()?.runtime.state;
  return state === 'running' || state === 'partial';
};

type OpenSitePayload = { siteId?: string; tab?: SiteViewTab };

/** The link sheet's line for sites.openSite: which site, and which tab when the payload names one. */
function describeOpenSite(
  { siteId, tab }: OpenSitePayload,
  t: (key: string, params?: Record<string, unknown>) => string,
) {
  if (tab === undefined)
    return t(siteId === undefined ? 'sites.handoff.openSite' : 'sites.handoff.openNamedSite');
  const params = { tab: t(`sites.tabs.${tab}`) };
  return t(siteId === undefined ? 'sites.handoff.openSiteTab' : 'sites.handoff.openNamedSiteTab', params);
}

/** A hand-off's site isn't there: the toast that says so. */
function siteNotFound(): void {
  const ctx = manager();
  ctx.toasts.show({
    kind: 'info',
    title: ctx.i18n.t('sites.handoff.siteNotFound'),
    reason: ctx.i18n.t('sites.handoff.siteNotFoundHint'),
  });
}

/** The site a hand-off names; undefined once a toast has said it isn't there, or that it couldn't be loaded. */
function siteNamed(siteId: string): Promise<Site | undefined> {
  return tryCore(
    'sites.error.load',
    () => manager().core.sites.get({ siteId }),
    (failure) => {
      if (failure.code !== 'NOT_FOUND') return false;
      siteNotFound();
      return true;
    },
  );
}

/**
 * sites.openSite's named site, when it is in the envelope's Project environment; otherwise "not found", whether it
 * exists or not, and undefined.
 */
async function environmentSite(siteId: string, { projectId, environmentKey }: HandoffArgs<OpenSitePayload>) {
  const site = await siteNamed(siteId);
  if (site === undefined) return undefined;
  const inEnvironment =
    projectId !== undefined &&
    environmentKey !== undefined &&
    site.projectId === projectId &&
    site.environmentKey === environmentKey;
  if (inEnvironment) return site.id;
  siteNotFound();
  return undefined;
}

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
export async function openInBrowser(site: Site): Promise<void> {
  // Phase 3 plan §3.6: a suspended site starts first, through its usual start (and approval).
  if (site.runtime.suspended === true && !(await useSitesStore().start(site.id))) return;
  const url = browserUrl(site, useHealthStore().localhostBroken);
  if (url === null) return;
  const { platform } = manager();
  const direct = site.directUrl;
  void platform
    .openExternal(url)
    .catch(() => (direct !== null && direct !== url ? platform.openExternal(direct) : undefined))
    .catch(() => undefined);
}

/** Copies one of the site's addresses (§7.2), and says so. */
export async function copyUrl(url: string): Promise<void> {
  const ctx = manager();
  await ctx.platform.clipboard.writeText(url);
  ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('sites.header.urlCopied') });
}

/** A hand-off while its command exists (a missing applet hides it), else null. */
export const available = (handoff: Handoff | null, exists: (id: string) => boolean): Handoff | null =>
  handoff !== null && exists(handoff.command) ? handoff : null;

/** Runs a hand-off; a failure says so in a toast. */
export async function runHandoff(handoff: Handoff): Promise<void> {
  await tryCore('sites.error.handoff', () => manager().commands.execute(handoff.command, handoff.args));
}

/** Tinker here, with the scratchpad named after the branch. */
export const tinkerOf = (site: Site): Handoff | null =>
  tinkerHandoff(
    site,
    manager().i18n.t('sites.header.tinkerName', { branch: site.branch?.name ?? site.name }),
  );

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

/** The Run branch dialog with a create form; without a Project there is no branch to run. */
function openRunBranch(form: CreateForm | null): void {
  if (form !== null) {
    useBranchStore().openCreate(form);
    return;
  }
  const ctx = manager();
  ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('sites.branch.error.noProject') });
}

type RunImagePayload = Omit<ImagePlanRequest, 'projectId'>;

/** sites.runImage: the Run image dialog for the envelope's Project, else the window's; without one, nothing to run beside. */
function runImage(args: HandoffArgs<RunImagePayload>): void {
  const projectId = args.projectId ?? useSitesStore().projectId;
  if (projectId === null || projectId === undefined) {
    const ctx = manager();
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('sites.branch.error.noProject') });
    return;
  }
  useImageRunStore().openFor({ projectId, ...args.payload });
}

/** sites.runBranch: the dialog pre-filled from the hand-off. */
function runBranch(args: HandoffArgs<RunBranchPayload>): void {
  openRunBranch(prefill(args, useSitesStore().projectId));
}

/** A palette verb's arguments: the window's Project environment, and the text after the phrase (§5.4). */
type VerbArgs = HandoffEnvelope<unknown> & { query?: string };

/** The environment's site, for a verb; a toast when it has none (its link points at a site that is gone). */
function verbSite(args: VerbArgs | undefined): Site | null {
  const site = linkedSite(useSitesStore().sites, args ?? {});
  if (site === null) {
    const ctx = manager();
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('sites.verb.noSite') });
  }
  return site;
}

/**
 * "run branch <name>": the Run branch dialog pre-filled through the ref field's rules (`origin/x` fetches x, `#12` is
 * a pull request). A name that is no branch opens the dialog with the text as typed, which says why. Runs nothing.
 */
function runBranchNamed(args: VerbArgs | undefined): void {
  const text = args?.query?.trim() ?? '';
  const ref = parseRef(text);
  const form = prefill({ ...args, payload: ref ?? { branch: text } }, useSitesStore().projectId);
  openRunBranch(form !== null && ref === null ? { ...form, handed: null } : form);
}

/** The shown site's hand-off, while its command exists. */
function shownHandoff(build: (site: Site) => Handoff | null, context: ContextKeys): Handoff | null {
  const site = shown();
  return site === null ? null : available(build(site), (id) => context.commandExists(id));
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
      // UI clarity audit 2, item 40: a getter, read whenever the palette or keymap shows it, so it says which one
      // happens now; with no site shown, both.
      get title() {
        const site = shown();
        if (site === null) return 'sites.command.toggle';
        return isActive(site.runtime.state) ? 'sites.command.stop' : 'sites.command.start';
      },
      category: 'sites.category',
      icon: Play,
      keybinding: { key: 'Mod+Enter' },
      ...gate([hasSite, 'sites.whyNot.noSite']),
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
      // Only while it runs, as the header's Restart.
      ...gate([hasSite, 'sites.whyNot.noSite'], [running, 'sites.whyNot.notRunning']),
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
      ...gate(
        [hasSite, 'sites.whyNot.noSite'],
        [() => (shown()?.url ?? null) !== null, 'sites.whyNot.noUrl'],
      ),
      run: () => {
        const site = shown();
        if (site) void openInBrowser(site);
      },
    },
    {
      id: 'sites.showLogs',
      title: 'sites.command.showLogs',
      category: 'sites.category',
      icon: ScrollText,
      keybinding: { key: 'Mod+Shift+L' },
      ...gate([hasSite, 'sites.whyNot.noSite']),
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
      // A Project overview's sites/site link, or the branch site a run returned (§4.6): its view, at the tab the
      // payload names. A payload's siteId (02 §5.bb) opens that site instead, only when it is in the envelope's
      // Project environment.
      id: 'sites.openSite',
      title: 'sites.command.openSite',
      category: 'sites.category',
      icon: Globe,
      palette: false,
      handoff: {
        kinds: [{ applet: 'sites', kind: 'site' }],
        describe: (payload, t) => describeOpenSite(payload as OpenSitePayload, t),
        // The target site shows in its own Project, or under No project, whatever Project the envelope names (UI-19):
        // the window switches there first. A payload's siteId is in the envelope's environment, or not opened at all.
        projectOf: async (args) => {
          const { targetId, payload } = args as HandoffArgs<OpenSitePayload>;
          if (payload.siteId !== undefined || targetId === undefined) return undefined;
          const site = await manager().core.sites.get({ siteId: targetId });
          return site.projectId;
        },
      },
      run: async (args) => {
        const envelope = args as HandoffArgs<OpenSitePayload>;
        const named = envelope.payload.siteId;
        let siteId: string | undefined;
        if (named !== undefined) siteId = await environmentSite(named, envelope);
        else if (envelope.targetId !== undefined) siteId = (await siteNamed(envelope.targetId))?.id;
        if (siteId !== undefined) useManagerUiStore().select(siteId, envelope.payload.tab);
      },
    },
    {
      // Workflow 12 (Phase 3 plan §3.5): the environment's parity view, for its Project's main site. It reads nothing
      // until the user presses Compare: the SSH session may ask about a host key or for a password.
      id: 'sites.compareEnvironment',
      title: 'sites.command.compareEnvironment',
      category: 'sites.category',
      icon: GitCompare,
      palette: false,
      handoff: { kinds: 'environment', describe: (_payload, t) => t('sites.handoff.compareEnvironment') },
      run: async (args) => {
        const { projectId, environmentKey } = (args as HandoffArgs | undefined) ?? { payload: {} };
        if (projectId === undefined || environmentKey === undefined) return;
        await manager()
          .commands.execute('app.switchApplet', { appletId: 'sites' })
          .catch(() => undefined);
        useParityStore().open({ projectId, environmentKey });
      },
    },
    {
      // Workflow 6 (capture and snapshot design §3.3): a request's id, from the review window or a link, opens its
      // site's Requests tab at it; an id that is malformed, expired or from another machine says "not found".
      id: 'sites.openRequest',
      title: 'sites.command.openRequest',
      category: 'sites.category',
      icon: Globe,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('sites.handoff.openRequest') },
      run: (args) => {
        const requestId = (args as HandoffArgs<{ requestId?: unknown }> | undefined)?.payload.requestId;
        return useRequestsStore().open(typeof requestId === 'string' ? requestId : '');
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
      // 2.73.0 (review Phase 3 plan §3.5): `review`'s Run image, or a link. Opens the Run image dialog for the image by
      // its digest and asks for the plan, which reads only; nothing runs until the user presses Run image.
      id: 'sites.runImage',
      title: 'sites.command.runImage',
      category: 'sites.category',
      icon: Container,
      palette: false,
      handoff: {
        kinds: [],
        describe: (payload, t) =>
          t('sites.handoff.runImage', { reference: (payload as RunImagePayload).reference }),
      },
      run: (args) => runImage(args as HandoffArgs<RunImagePayload>),
    },
    {
      // §10.5: "start site" in the palette starts the environment's site and shows it.
      id: 'sites.startSite',
      title: 'sites.command.startSite',
      category: 'sites.category',
      icon: Play,
      palette: false,
      verb: { phrase: 'sites.verb.startSite', needs: { applet: 'sites', kind: 'site' } },
      run: async (args) => {
        const site = verbSite(args as VerbArgs | undefined);
        if (site === null) return;
        useManagerUiStore().select(site.id);
        if (!isActive(site.runtime.state)) await useSitesStore().start(site.id);
      },
    },
    {
      // §10.5: "open site" opens the environment's site in the browser, from any applet.
      id: 'sites.openSiteUrl',
      title: 'sites.command.openSiteUrl',
      category: 'sites.category',
      icon: ExternalLink,
      palette: false,
      global: true,
      verb: { phrase: 'sites.verb.openSite', needs: { applet: 'sites', kind: 'site' } },
      run: (args) => {
        const site = verbSite(args as VerbArgs | undefined);
        if (site === null) return;
        if (site.url !== null) {
          void openInBrowser(site);
          return;
        }
        const ctx = manager();
        ctx.toasts.show({
          kind: 'info',
          title: ctx.i18n.t('sites.verb.notRunning', { name: site.name }),
          action: {
            label: ctx.i18n.t('sites.overview.action.start'),
            run: () => void ctx.commands.execute('sites.startSite', args).catch(() => undefined),
          },
        });
      },
    },
    {
      // §10.5: "run branch <name>", its own command, never a catalogue hand-off or a link.
      id: 'sites.runBranchNamed',
      title: 'sites.command.runBranchNamed',
      category: 'sites.category',
      icon: GitBranch,
      palette: false,
      verb: {
        phrase: 'sites.verb.runBranch',
        needs: { applet: 'sites', kind: 'site' },
        argument: { placeholder: 'sites.verb.branchName' },
      },
      run: (args) => runBranchNamed(args as VerbArgs | undefined),
    },
    {
      // §4.6: the shown site's database in the database applet (the header's Open database).
      id: 'sites.openDatabase',
      title: 'sites.command.openDatabase',
      category: 'sites.category',
      icon: Database,
      when: (context) => shownHandoff(openDatabaseHandoff, context) !== null,
      run: async (_args, { context }) => {
        const handoff = shownHandoff(openDatabaseHandoff, context);
        if (handoff) await runHandoff(handoff);
      },
    },
    {
      // §6.3: a scratchpad in `code` that runs in the shown site (the header's Tinker here).
      id: 'sites.tinker',
      title: 'sites.command.tinker',
      category: 'sites.category',
      icon: SquareTerminal,
      when: (context) => shownHandoff(tinkerOf, context) !== null,
      run: async (_args, { context }) => {
        const handoff = shownHandoff(tinkerOf, context);
        if (handoff) await runHandoff(handoff);
      },
    },
    {
      // §9.1 item 8: the shown branch site's runs on the Project's timeline (the branch line's Runs).
      id: 'sites.showBranchRuns',
      title: 'sites.command.showBranchRuns',
      category: 'sites.category',
      icon: History,
      when: (context) => shownHandoff(runsHandoff, context) !== null,
      run: async (_args, { context }) => {
        const handoff = shownHandoff(runsHandoff, context);
        if (handoff) await runHandoff(handoff);
      },
    },
    {
      // The shown branch site's remove plan (§9.2): the git branch itself stays.
      id: 'sites.removeBranch',
      title: 'sites.command.removeBranch',
      category: 'sites.category',
      icon: Trash2,
      ...gate(
        [hasSite, 'sites.whyNot.noSite'],
        [() => (shown()?.branch ?? null) !== null, 'sites.whyNot.notBranch'],
      ),
      run: () => {
        const site = shown();
        if (site?.branch) useBranchStore().openSite('remove', site.id);
      },
    },
    {
      // Workflow 7: `review`'s Reset database…, for the branch site a run returned. Destructive, so never from a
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
