import { FolderGit2, ListChecks, Play, RotateCcw, Rocket, Server, ShieldCheck, Square } from '@lucide/vue';
import type { ProvisionModuleId } from '@suite/contracts';

import { gate } from '#app/shell/gate';
import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { useRunStore } from '../stores/run';
import { useTargetsStore } from '../stores/targets';
import { targetTabOf, useDeployUiStore, type TargetTab } from '../stores/ui';
import { isFinal } from './view';

// The deploys feature's commands (deploy applet design §4.3) and its hand-offs (§3.10). Keys are the applet's own:
// commands are active only while the deploy applet is on screen (spec 03 §7.1). No command starts a deploy on arrival:
// Deploy opens the Deploy sheet, whose button starts prepare, which changes nothing live; going live always takes
// deploy.approve.

type Envelope<P = Record<string, never>> = Partial<HandoffArgs<P>> | undefined;

/** The environment a command acts on: the envelope's, else the one on screen. */
function environmentOf(args: Envelope<unknown>): string | null {
  const ui = useDeployUiStore();
  const key = args?.environmentKey;
  return key !== undefined && useTargetsStore().target(key) ? key : ui.shownKey;
}

function showTarget(args: Envelope<unknown>, tab: TargetTab): void {
  const key = environmentOf(args);
  if (key !== null) useDeployUiStore().select(key, tab);
}

/** Opens a run by id (a notification, a link, the Activity list). */
function openRun(args: Envelope<{ deployId: string }>): void {
  const deployId = args?.payload?.deployId;
  if (deployId !== undefined) useDeployUiStore().openRun(deployId);
}

type ServerHandoff = { serverId: string; jobId?: string; provisionId?: string; fix?: ProvisionModuleId };

/**
 * Opens a Server's page (the sidebar, a job's or a provisioning run's notification, a finding's Fix in {applet.monitor}):
 * the servers feature draws it, at the job or the run, which it only reads, or at the Provision tab with `fix`'s module
 * set, which applies nothing.
 */
function openServer(args: Envelope<ServerHandoff>): void {
  const payload = args?.payload;
  if (payload?.serverId !== undefined)
    useDeployUiStore().openServer(payload.serverId, {
      jobId: payload.jobId ?? null,
      provisionId: payload.provisionId ?? null,
      fix: payload.fix ?? null,
    });
}

const shownRun = () => useRunStore().run;
const hasTarget = (): boolean => useDeployUiStore().shown !== null;

export function deploysCommands(): CommandDefinition<unknown>[] {
  return [
    {
      // Workflow 10 and the toolbar's Deploy: the Deploy sheet, pre-filled with the envelope's ref (review's "Deploy
      // this" passes the signed-off SHA), else the environment's branch.
      id: 'deploy.deploy',
      title: 'deploy.command.deploy',
      category: 'deploy.category',
      icon: Rocket,
      keybinding: { key: 'Mod+Shift+D' },
      handoff: {
        kinds: 'environment',
        describe: (payload, t) =>
          (payload as { ref?: string } | undefined)?.ref === undefined
            ? t('deploy.handoff.deploy')
            : t('deploy.handoff.deployRef', { ref: (payload as { ref: string }).ref }),
      },
      verb: { phrase: 'deploy.verb.deploy' },
      // With no environment to deploy to, it would do nothing (UI clarity audit 2, item 30).
      ...gate([hasTarget, 'deploy.whyNot.noTarget']),
      run: (args) => {
        const envelope = args as Envelope<{ ref?: string }>;
        const environmentKey = environmentOf(envelope);
        if (environmentKey === null) return;
        const settings = useTargetsStore().target(environmentKey)?.settings ?? null;
        const ref = envelope?.payload?.ref ?? settings?.branch ?? '';
        useDeployUiStore().sheet = { environmentKey, ref };
      },
    },
    // ⌘. stops the run shown: Cancel deploy while it runs, Discard plan while its plan waits for approval, each named
    // for what it does (UI clarity audit 2, item 30).
    {
      id: 'deploy.cancel',
      title: 'deploy.command.cancel',
      category: 'deploy.category',
      icon: Square,
      keybinding: { key: 'Mod+.' },
      // The checks stop at the first that fails, so the later ones have a run.
      ...gate(
        [() => shownRun() !== null, 'deploy.whyNot.noRun'],
        [() => !isFinal(shownRun()!.state), 'deploy.whyNot.finished'],
        [
          () => shownRun()!.state !== 'awaitingApproval',
          'deploy.whyNot.awaitingApproval',
          { command: 'deploy.command.discardPlan' },
        ],
      ),
      run: () => useRunStore().cancel(),
    },
    {
      id: 'deploy.discardPlan',
      title: 'deploy.command.discardPlan',
      category: 'deploy.category',
      icon: Square,
      keybinding: { key: 'Mod+.' },
      ...gate([() => shownRun()?.state === 'awaitingApproval', 'deploy.whyNot.noPlan']),
      run: () => useRunStore().cancel(),
    },
    {
      // Roll back: the environment's Releases, where each kept release has Prepare rollback to this release.
      id: 'deploy.rollback',
      title: 'deploy.command.rollback',
      category: 'deploy.category',
      icon: RotateCcw,
      ...gate([hasTarget, 'deploy.whyNot.noTarget']),
      verb: { phrase: 'deploy.verb.rollback' },
      run: (args) => showTarget(args as Envelope, 'releases'),
    },
    {
      // The environment at the tab the payload names (the servers feature's Edit in recipe asks for 'recipe'), else at
      // its Activity.
      id: 'deploy.openTarget',
      title: 'deploy.command.openTarget',
      category: 'deploy.category',
      icon: FolderGit2,
      verb: { phrase: 'deploy.verb.open' },
      run: (args) => {
        const tab = (args as Envelope<{ tab?: unknown }>)?.payload?.tab;
        showTarget(args as Envelope, targetTabOf(tab) ?? 'activity');
      },
    },
    {
      id: 'deploy.runChecks',
      title: 'deploy.command.runChecks',
      category: 'deploy.category',
      icon: ListChecks,
      ...gate([hasTarget, 'deploy.whyNot.noTarget']),
      run: (args) => {
        const key = environmentOf(args as Envelope);
        if (key === null) return;
        const ui = useDeployUiStore();
        ui.select(key, 'checks');
        ui.checksAsked = key;
      },
    },
    {
      // Notifications and links: a run, read-only until the user acts on it.
      id: 'deploy.openDeploy',
      title: 'deploy.command.openDeploy',
      category: 'deploy.category',
      icon: Play,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('deploy.handoff.openDeploy') },
      run: (args) => openRun(args as Envelope<{ deployId: string }>),
    },
    {
      // Workflow 9: the run at its failing step (the step list marks it; the log ends with its last lines).
      id: 'deploy.openFailedDeploy',
      title: 'deploy.command.openFailedDeploy',
      category: 'deploy.category',
      icon: Play,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('deploy.handoff.openFailedDeploy') },
      run: (args) => openRun(args as Envelope<{ deployId: string }>),
    },
    {
      // Workflow 8: the run's plan at its migrations.
      id: 'deploy.previewMigrations',
      title: 'deploy.command.previewMigrations',
      category: 'deploy.category',
      icon: Play,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('deploy.handoff.previewMigrations') },
      run: (args) => openRun(args as Envelope<{ deployId: string }>),
    },
    {
      // Workflow 10 (deploy Phase 4 plan §3.1.2): the run with its smoke checks and their Run button. It runs nothing on
      // arrival, so a link may open it.
      id: 'deploy.runSmokeChecks',
      title: 'deploy.command.runSmokeChecks',
      category: 'deploy.category',
      icon: ShieldCheck,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('deploy.handoff.runSmokeChecks') },
      run: (args) => {
        const deployId = (args as Envelope<{ deployId: string }>)?.payload?.deployId;
        if (deployId === undefined) return;
        const ui = useDeployUiStore();
        ui.smokeAsked = deployId;
        ui.openRun(deployId);
      },
    },
    {
      // Phase 2 plan §3.8: the Server page, at a job when the payload names one.
      id: 'deploy.openServer',
      title: 'deploy.command.openServer',
      category: 'deploy.category',
      icon: Server,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('deploy.handoff.openServer') },
      run: (args) => openServer(args as Envelope<ServerHandoff>),
    },
  ];
}
