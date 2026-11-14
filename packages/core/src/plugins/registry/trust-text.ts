import { withBrand } from '@suite/brand';
import type { DriverFeature, MainMethods } from '@suite/contracts';

import type { RegistryPlugin, RegistryVersion } from './schema';

// Main's trust prompt, as text (WP 5.2 §3.6; review of #509 item 3): the core renders the same title, message and
// detail lines as main's `pluginBox` (apps/desktop/src/main/confirm-plugin.ts, its English locale), escaping included,
// so askOnce's length check and `pnpm plugins:registry check` count exactly what the box shows. A desktop test keeps
// the two equal. A translated box can be longer; main refuses one past the limits unseen.

export type TrustPromptPlugin = MainMethods['main.confirmPlugin']['params']['plugin'];

/** `askOnce`'s limits on what a dialog shows (programs/ask-once.ts): lines, and characters summed over them. */
export const TRUST_PROMPT_LIMITS = { lines: 40, chars: 2048 } as const;
/** The most failing groups the box names. */
const FAILED_GROUPS_SHOWN = 8;

const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu;
const escaped = (char: string): string =>
  `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}}`;
/** As main's dialog-text.ts `visible`: hidden characters written escaped. */
const visible = (text: string): string => text.replace(HIDDEN, escaped);
/** As main's dialog-text.ts `quoted`: one unambiguous double-quoted value. */
const quoted = (text: string): string =>
  `"${visible(text.replace(/[\\"]/g, '\\$&')).replace(/ {2,}|^ +| +$/g, (spaces) => escaped(' ').repeat(spaces.length))}"`;

const READS: Partial<Record<DriverFeature, string>> = {
  explainPlan: 'query plans',
  explainAnalyze: 'query plans with timing, which run the query',
  processList: 'server activity',
  locks: 'locks',
  serverStatus: 'server status',
  serverVariables: 'server settings',
  principals: 'users and roles',
  privileges: 'privileges',
};
const ACTS: Partial<Record<DriverFeature, string>> = {
  killProcess: 'stopping other sessions',
  securityDdl: 'creating and changing users and roles',
};

type Claims = TrustPromptPlugin['claims'];
type Publisher = NonNullable<TrustPromptPlugin['publisher']>;

const list = (items: readonly string[]): string => items.join(', ');
const words = (features: readonly string[], wording: Partial<Record<DriverFeature, string>>): string[] =>
  features.flatMap((feature) => wording[feature as DriverFeature] ?? []);
const engines = (claims: Pick<Claims, 'engines'>): string[] =>
  claims.engines.map((e) => `${quoted(e.displayName)} (${visible(String(e.engine))})`);
const schemes = (items: readonly string[]): string[] => items.map((scheme) => `${visible(scheme)}://`);
const extensions = (items: readonly string[]): string[] => items.map((ext) => `.${visible(ext)}`);
const line = (template: (items: string) => string, items: string[]): string[] =>
  items.length === 0 ? [] : [template(list(items))];
const publisherName = (publisher: Publisher | null): string =>
  publisher === null ? 'unknown' : `${quoted(publisher.name)} (github.com/${visible(publisher.github)})`;

function opens(claims: Claims): string[] {
  const parts = [
    ...line((items) => `${items} links`, schemes(claims.urlSchemes)),
    ...line((items) => `${items} files`, extensions(claims.fileExtensions)),
  ];
  return parts.length === 0 ? [] : [`Opens: ${list(parts)}`];
}

function conformance(summary: TrustPromptPlugin['conformance']): string {
  if (summary === null) return 'Conformance: no results recorded.';
  const results = Object.values(summary.engines);
  const failed = results.flatMap((result) => result.failed);
  if (failed.length === 0)
    return `Conformance: ${results.reduce((sum, r) => sum + r.passed.length, 0)} groups passed, ${results.reduce((sum, r) => sum + r.skipped.length, 0)} skipped.`;
  const groups = [...new Set(failed.map((f) => quoted(f.group)))];
  const named =
    groups.length > FAILED_GROUPS_SHOWN
      ? [...groups.slice(0, FAILED_GROUPS_SHOWN), `${groups.length - FAILED_GROUPS_SHOWN} more`]
      : groups;
  return `Conformance: ${failed.length} checks failed, in ${list(named)}.`;
}

function changes(plugin: TrustPromptPlugin): string[] {
  const { previous } = plugin;
  if (previous === null) return [];
  const added = (now: readonly string[], before: readonly string[]): string[] =>
    now.filter((x) => !before.includes(x));
  const before = previous.claims;
  const newEngines = plugin.claims.engines.filter((e) => !before.engines.some((b) => b.engine === e.engine));
  const lines = [
    ...(previous.publisher?.github !== plugin.publisher?.github
      ? [
          `The publisher changed from ${publisherName(previous.publisher)} to ${publisherName(plugin.publisher)}.`,
        ]
      : []),
    ...line((items) => `New engines: ${items}`, engines({ engines: newEngines })),
    ...line(
      (items) => `New links it opens: ${items}`,
      schemes(added(plugin.claims.urlSchemes, before.urlSchemes)),
    ),
    ...line(
      (items) => `New files it opens: ${items}`,
      extensions(added(plugin.claims.fileExtensions, before.fileExtensions)),
    ),
    ...line(
      (items) => `New server reads: ${items}`,
      words(added(plugin.claims.features, before.features), { ...READS, ...ACTS }),
    ),
    ...(previous.source !== plugin.source
      ? [
          plugin.source === 'file'
            ? 'It now comes from a file, not the driver registry.'
            : 'It now comes from the driver registry, not a file.',
        ]
      : []),
  ];
  return lines.length === 0 ? [] : ['', 'What changed since you trusted it:', ...lines];
}

/** The box's title, message and detail lines, as main's `pluginBox` words them in English. */
export function trustPromptBox(
  plugin: TrustPromptPlugin,
  platform: NodeJS.Platform,
): {
  title: string;
  message: string;
  detail: string[];
} {
  const file = plugin.source === 'file';
  const detail = [
    withBrand(
      "Installing a driver means trusting it with your account. It runs with your permissions: it can read {brand}'s data folder, including your saved connections, and open its own network connections.",
    ),
    ...(platform === 'darwin' ? [] : [withBrand('It can also decrypt every password {brand} has saved.')]),
    withBrand(
      file
        ? "{brand} checks that the file holds a driver for this computer. It can't check who made it or what the driver does."
        : "{brand} checks that its files are the ones its listing names. It can't check what the driver does.",
    ),
    '',
    file || plugin.publisher === null
      ? withBrand(
          "Publisher: unknown. This file didn't come from the driver registry, so {brand} can't tell who made it.",
        )
      : `Publisher: ${quoted(plugin.publisher.name)} (github.com/${visible(plugin.publisher.github)})`,
    ...(file || plugin.repository === null ? [] : [`Repository: ${visible(plugin.repository)}`]),
    ...(file || plugin.license === null ? [] : [`Licence: ${quoted(plugin.license)}`]),
    `Engines: ${list(engines(plugin.claims))}`,
    ...opens(plugin.claims),
    ...line((items) => `Reads from the server: ${items}`, words(plugin.claims.features, READS)),
    ...line((items) => `Acts on the server: ${items}`, words(plugin.claims.features, ACTS)),
    conformance(plugin.conformance),
    `SHA-256: ${plugin.archiveSha256}`,
    ...changes(plugin),
    '',
    withBrand("If you cancel, {brand} won't ask about this driver again until it restarts."),
  ];
  return {
    title: file
      ? 'Install a driver from an unknown publisher?'
      : plugin.update
        ? "Trust this driver's update?"
        : 'Install this driver?',
    message: `${quoted(plugin.name)} (${visible(String(plugin.id))}) ${visible(plugin.version)} runs on this computer as you.`,
    detail,
  };
}

/**
 * The box as askOnce's `shown` pieces: the title, the message, then each detail line with the line break main shows
 * after it, so the pieces count main's lines and their lengths sum to main's characters.
 */
export function trustPromptPieces(plugin: TrustPromptPlugin, platform: NodeJS.Platform): string[] {
  const { title, message, detail } = trustPromptBox(plugin, platform);
  return [title, message, ...detail.map((text, i) => (i < detail.length - 1 ? `${text}\n` : text))];
}

/** A listed version's first-install prompt, the longest it can be (with the passwords line). */
export function listingPrompt(plugin: RegistryPlugin, version: RegistryVersion): TrustPromptPlugin {
  return {
    id: plugin.id,
    name: plugin.name,
    version: version.version,
    update: false,
    source: 'registry',
    publisher: {
      name: plugin.publisher.name,
      github: plugin.publisher.github,
      url: `https://github.com/${plugin.publisher.github}`,
    },
    repository: plugin.repository,
    license: plugin.license,
    claims: version.claims,
    conformance: version.conformance,
    archiveSha256: version.artifacts[0]?.sha256 ?? '0'.repeat(64),
    previous: null,
  };
}

/**
 * The same version as an update, at its longest (review of #525, L3): a previous version from a file, by another
 * publisher with the longest name and login, that claimed nothing, so every "What changed" line shows.
 */
export function worstUpdatePrompt(plugin: RegistryPlugin, version: RegistryVersion): TrustPromptPlugin {
  return {
    ...listingPrompt(plugin, version),
    update: true,
    previous: {
      publisher: {
        name: 'x'.repeat(64),
        github: 'x'.repeat(39),
        url: `https://github.com/${'x'.repeat(39)}`,
      },
      source: 'file',
      claims: { engines: [], urlSchemes: [], fileExtensions: [], features: [] },
    },
  };
}

/** Why `pieces` are too long for the trust prompt (more than 40 lines or 2,048 characters), or null. */
export function trustPromptProblem(pieces: readonly string[]): string | null {
  const chars = pieces.reduce((sum, piece) => sum + piece.length, 0);
  if (pieces.length > TRUST_PROMPT_LIMITS.lines)
    return `the trust prompt is ${pieces.length} lines, over ${TRUST_PROMPT_LIMITS.lines}`;
  if (chars > TRUST_PROMPT_LIMITS.chars)
    return `the trust prompt is ${chars.toLocaleString('en')} characters, over ${TRUST_PROMPT_LIMITS.chars.toLocaleString('en')}`;
  return null;
}
