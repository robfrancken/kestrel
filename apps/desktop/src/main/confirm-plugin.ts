import { suiteError, type DriverFeature, type MainMethods } from '@suite/contracts';

import { confirmInBox, type ConfirmBox, type ConfirmerDeps } from './confirm-command';
import { quoted, visible } from './dialog-text';
import { t, type StringKey } from './strings';

// WP 5.2 PR 5 (plan §3.6): main's own trust prompt before a driver is installed or updated (`main.confirmPlugin`).
// Only the core asks, through askOnce: renderers have no route to `main.*`, so a compromised one can neither show nor
// answer it. The box says in plain words that the driver runs as you, so installing it means trusting it with your
// account; who published it, or, for a file, that no one can tell; what it claims (engines, links and files it opens,
// what it reads from the server); its conformance, failing groups named; and, when the core asks again because the
// publisher, the claims or the source changed, what changed. Every value is escaped (dialog-text.ts), so control and
// bidi characters can't disguise it. A box doesn't scroll, so one over askOnce's limits is refused unseen. Cancel is
// the default; only Install (or Update) confirms. A decline holds until the core restarts (askOnce), and the box says so.

type PluginParams = MainMethods['main.confirmPlugin']['params'];
type Plugin = PluginParams['plugin'];
type Publisher = NonNullable<Plugin['publisher']>;
type Claims = Plugin['claims'];

/** The `main.confirmPlugin` handler: `{ confirmed: true }` only when the user chose Install or Update. */
export type PluginConfirmer = (params: PluginParams, signal: AbortSignal) => Promise<{ confirmed: boolean }>;

/** askOnce's limits (core `programs/ask-once.ts`): what the box shows must fit them, or it isn't shown. */
export const PLUGIN_BOX_MAX_CHARACTERS = 2_048;
const PLUGIN_BOX_MAX_LINES = 40;
/** The most failing groups the box names; the count says how many checks failed in all. */
const FAILED_GROUPS_SHOWN = 8;

/** How the box words each feature: what the driver reads from the server, or what it does there. */
const READS: Partial<Record<DriverFeature, StringKey>> = {
  explainPlan: 'plugin.feature.explainPlan',
  explainAnalyze: 'plugin.feature.explainAnalyze',
  processList: 'plugin.feature.processList',
  locks: 'plugin.feature.locks',
  serverStatus: 'plugin.feature.serverStatus',
  serverVariables: 'plugin.feature.serverVariables',
  principals: 'plugin.feature.principals',
  privileges: 'plugin.feature.privileges',
};
const ACTS: Partial<Record<DriverFeature, StringKey>> = {
  killProcess: 'plugin.feature.killProcess',
  securityDdl: 'plugin.feature.securityDdl',
};

const list = (items: readonly string[]): string => items.join(', ');
const words = (
  features: readonly DriverFeature[],
  wording: Partial<Record<DriverFeature, StringKey>>,
): string[] =>
  features.flatMap((feature) => {
    const key = wording[feature];
    return key === undefined ? [] : [t(key)];
  });
const engines = (claims: Pick<Claims, 'engines'>): string[] =>
  claims.engines.map((e) => `${quoted(e.displayName)} (${visible(String(e.engine))})`);
const schemes = (items: readonly string[]): string[] => items.map((scheme) => `${visible(scheme)}://`);
const extensions = (items: readonly string[]): string[] => items.map((ext) => `.${visible(ext)}`);
const publisherText = (publisher: Publisher | null): string =>
  publisher === null
    ? t('plugin.publisher.nobody')
    : t('plugin.publisher.named', { name: quoted(publisher.name), login: visible(publisher.github) });

/** "Opens: csv:// links, .csv, .tsv files", or nothing when it claims neither. */
function opens(claims: Claims): string[] {
  const parts = [
    ...(claims.urlSchemes.length > 0
      ? [t('plugin.opens.links', { schemes: list(schemes(claims.urlSchemes)) })]
      : []),
    ...(claims.fileExtensions.length > 0
      ? [t('plugin.opens.files', { extensions: list(extensions(claims.fileExtensions)) })]
      : []),
  ];
  return parts.length === 0 ? [] : [t('plugin.opens', { items: list(parts) })];
}

/** The conformance line: passed and skipped groups, or the failed checks with their groups named. */
function conformance(summary: Plugin['conformance']): string {
  if (summary === null) return t('plugin.conformance.none');
  const results = Object.values(summary.engines);
  const failed = results.flatMap((result) => result.failed);
  if (failed.length === 0)
    return t('plugin.conformance.passed', {
      passed: results.reduce((sum, result) => sum + result.passed.length, 0),
      skipped: results.reduce((sum, result) => sum + result.skipped.length, 0),
    });
  const groups = [...new Set(failed.map((f) => quoted(f.group)))];
  const named =
    groups.length > FAILED_GROUPS_SHOWN
      ? [
          ...groups.slice(0, FAILED_GROUPS_SHOWN),
          t('plugin.conformance.more', { count: groups.length - FAILED_GROUPS_SHOWN }),
        ]
      : groups;
  return t('plugin.conformance.failed', { failed: failed.length, groups: list(named) });
}

/** What changed since the previous prompt: the publisher, what it claims anew, and the source; empty when none did. */
function changes(plugin: Plugin): string[] {
  const { previous } = plugin;
  if (previous === null) return [];
  const added = (now: readonly string[], before: readonly string[]): string[] =>
    now.filter((x) => !before.includes(x));
  const before = previous.claims;
  const newEngines = plugin.claims.engines.filter((e) => !before.engines.some((b) => b.engine === e.engine));
  const newReads = words(added(plugin.claims.features, before.features) as DriverFeature[], {
    ...READS,
    ...ACTS,
  });
  const lines = [
    ...(previous.publisher?.github !== plugin.publisher?.github
      ? [
          t('plugin.changed.publisher', {
            from: publisherName(previous.publisher),
            to: publisherName(plugin.publisher),
          }),
        ]
      : []),
    ...(newEngines.length > 0
      ? [t('plugin.changed.engines', { engines: list(engines({ engines: newEngines })) })]
      : []),
    ...line('plugin.changed.links', 'schemes', schemes(added(plugin.claims.urlSchemes, before.urlSchemes))),
    ...line(
      'plugin.changed.files',
      'extensions',
      extensions(added(plugin.claims.fileExtensions, before.fileExtensions)),
    ),
    ...line('plugin.changed.reads', 'features', newReads),
    ...(previous.source !== plugin.source
      ? [t(plugin.source === 'file' ? 'plugin.changed.toFile' : 'plugin.changed.toRegistry')]
      : []),
  ];
  return lines.length === 0 ? [] : ['', t('plugin.changed'), ...lines];
}

const line = (key: StringKey, name: string, items: string[]): string[] =>
  items.length === 0 ? [] : [t(key, { [name]: list(items) })];

/** A publisher in a "changed from … to …" line: "Acme Data (github.com/acme)", or "unknown". */
const publisherName = (publisher: Publisher | null): string =>
  publisher === null
    ? t('plugin.publisher.unknown')
    : `${quoted(publisher.name)} (github.com/${visible(publisher.github)})`;

/** The box for `plugin` on `platform`, as plan §3.6 words it. */
export function pluginBox(plugin: Plugin, platform: NodeJS.Platform): ConfirmBox {
  const file = plugin.source === 'file';
  const reads = words(plugin.claims.features, READS);
  const acts = words(plugin.claims.features, ACTS);
  const detail = [
    t('plugin.trust'),
    ...(platform === 'darwin' ? [] : [t('plugin.passwords')]),
    t(file ? 'plugin.checks.file' : 'plugin.checks.listing'),
    '',
    publisherText(file ? null : plugin.publisher),
    // A file's repository and licence are its own claims, not the registry's: never shown (review of #509).
    ...(file || plugin.repository === null
      ? []
      : [t('plugin.repository', { repository: visible(plugin.repository) })]),
    ...(file || plugin.license === null ? [] : [t('plugin.license', { license: quoted(plugin.license) })]),
    t('plugin.engines', { engines: list(engines(plugin.claims)) }),
    ...opens(plugin.claims),
    ...line('plugin.reads', 'features', reads),
    ...line('plugin.acts', 'features', acts),
    conformance(plugin.conformance),
    t('plugin.sha256', { sha256: plugin.archiveSha256 }),
    ...changes(plugin),
    '',
    t('plugin.declineHolds'),
  ];
  return {
    title: t(file ? 'plugin.title.file' : plugin.update ? 'plugin.title.update' : 'plugin.title.install'),
    message: t('plugin.message', {
      name: quoted(plugin.name),
      id: visible(String(plugin.id)),
      version: visible(plugin.version),
    }),
    detail: detail.join('\n'),
    buttons: [t(plugin.update ? 'plugin.update' : 'plugin.install'), t('plugin.cancel')],
  };
}

/** Whether a box fits askOnce's limits, so the user can see all of it at once. */
function reviewable(box: ConfirmBox): boolean {
  const text = [box.title, box.message, box.detail];
  const lines = text.reduce((sum, part) => sum + part.split('\n').length, 0);
  return lines <= PLUGIN_BOX_MAX_LINES && text.join('').length <= PLUGIN_BOX_MAX_CHARACTERS;
}

/**
 * Shows the trust prompt (see `confirmInBox`); INVALID_INPUT, without showing anything, when it wouldn't fit askOnce's
 * limits (the core's own check refuses such a driver first).
 */
export function createPluginConfirmer(
  deps: ConfirmerDeps,
  platform: NodeJS.Platform = process.platform,
): PluginConfirmer {
  return (params, signal) => {
    const box = pluginBox(params.plugin, platform);
    if (!reviewable(box))
      return Promise.reject(suiteError('INVALID_INPUT', 'The trust prompt would be too long to review'));
    return confirmInBox(deps, params.windowId, box, signal);
  };
}
