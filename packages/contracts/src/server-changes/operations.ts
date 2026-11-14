import { z } from 'zod';

import {
  RungSchema,
  RungSourceSchema,
  Sha256HexSchema,
  TeamOriginSchema,
  type Rung,
  type RungSource,
  type TeamOrigin,
} from '#contracts/protection';
import { hasControl, utf8Text } from '#contracts/text';

// A server change's vocabulary, shared by {applet.deploy}'s change sets and {applet.monitor}'s plans (monitor applet
// design §4.9, 2.61.0): the paths a change set may write and their drift, the operations it runs exactly as shown,
// its warnings, and the rung its approval walks. Moved here from applets/deploy (server.ts, changes.ts, runs.ts),
// which re-export it under the same names, so {applet.monitor} can show a plan without importing {applet.deploy}.

// ── Managed paths and drift (deploy Phase 2 plan §3.2, §3.4) ─────────────────────────────────────────────────────

/**
 * §3.2: `handEdited`, the header's hash isn't the live body's; `outOfDate`, the header matches but the project file
 * renders something else; `missing`, expected and absent; `foreign`, a file at a managed path with no header.
 */
export const MANAGED_DRIFTS = ['none', 'handEdited', 'outOfDate', 'missing', 'foreign'] as const;
export type ManagedDrift = (typeof MANAGED_DRIFTS)[number];

/**
 * The folders {applet.deploy} writes managed files into (§3.4; deploy Phase 3 plan §3.2 for the next six, deploy
 * Phase 4 plan §3.4 for the next three, monitor applet design §4.8 for the next three and §4.10 for the next three,
 * and a backup's restore script last, 2.67.0), in an order the core maps to areas, one area per pattern; the core also
 * checks the `<exe>-` name. sshd keeps the first value it reads, and cloud images ship `50-cloud-init.conf`, so
 * provisioning's drop-ins start `00-`.
 */
export const MANAGED_PATH_PATTERNS: readonly RegExp[] = [
  /^\/etc\/nginx\/sites-available\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/php\/\d+\.\d+\/fpm\/pool\.d\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/supervisor\/conf\.d\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/cron\.d\/[A-Za-z0-9_-]{1,120}$/, // Debian's cron ignores names with a `.`
  /^\/etc\/letsencrypt\/renewal-hooks\/deploy\/[A-Za-z0-9_-]{1,120}$/,
  /^\/etc\/ssh\/sshd_config\.d\/00-[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/ssh\/[A-Za-z0-9_-]{1,60}-keys\/[a-z_][a-z0-9_-]{0,31}$/, // the deploy user's keys, named by the user
  /^\/etc\/systemd\/system\/[A-Za-z0-9_-]{1,120}\.service$/,
  /^\/etc\/apt\/apt\.conf\.d\/[A-Za-z0-9_-]{1,120}$/,
  /^\/etc\/apt\/sources\.list\.d\/[A-Za-z0-9_-]{1,120}\.sources$/,
  /^\/etc\/[A-Za-z0-9_-]{1,60}\/provision\.conf$/,
  // Deploy Phase 4 plan §3.4 (2.36.0): a backup's timer and the script its service runs (`backup`), then a
  // heartbeat's timer (`heartbeat`). Their `.service` units match the systemd pattern above, so PR 7's managedArea
  // decides `<exe>-backup-*` and `<exe>-heartbeat-*` service units by name. A heartbeat's own file, which holds its
  // URL, is never a managed path: no change set can show it.
  /^\/etc\/systemd\/system\/[A-Za-z0-9_-]{1,60}-backup-[a-z0-9][a-z0-9-]{0,31}\.timer$/,
  /^\/usr\/local\/lib\/[A-Za-z0-9_-]{1,60}\/backup-[a-z0-9][a-z0-9-]{0,31}\.sh$/,
  /^\/etc\/systemd\/system\/[A-Za-z0-9_-]{1,60}-heartbeat-[a-z0-9][a-z0-9-]{0,31}\.timer$/,
  // Monitor applet design §4.8 (2.60.0): the monitor login's sudoers file (no `.` in the name: sudo skips those), its
  // read helper, and the list of root-only logs the helper may read (`monitorAccess`). The login's keys file is the
  // keys folder's pattern above.
  /^\/etc\/sudoers\.d\/[A-Za-z0-9_-]{1,60}-monitor$/,
  /^\/usr\/local\/lib\/[A-Za-z0-9_-]{1,60}\/monitor-read$/,
  /^\/etc\/[A-Za-z0-9_-]{1,60}\/monitor-sources\.conf$/,
  // Monitor applet design §4.10 (2.61.0): the watcher's script, its config and its timer (`monitorWatcher`); its
  // `<exe>-monitor-watch.service` matches the systemd pattern above, decided by name. Its channels file, which holds
  // the webhook URL and the e-mail address, is never a managed path: no change set can show it.
  /^\/usr\/local\/lib\/[A-Za-z0-9_-]{1,60}\/monitor-watch\.sh$/,
  /^\/etc\/[A-Za-z0-9_-]{1,60}\/monitor-watch\.conf$/,
  /^\/etc\/systemd\/system\/[A-Za-z0-9_-]{1,60}-monitor-watch\.timer$/,
  // 2.67.0 (WP 15.28): the script a backup's restore runs (`backup`), rendered for each restore with its dump and app.
  /^\/usr\/local\/lib\/[A-Za-z0-9_-]{1,60}\/restore-[a-z0-9][a-z0-9-]{0,31}\.sh$/,
];

// ── Operations and warnings (deploy Phase 2 plan §3.1) ───────────────────────────────────────────────────────────

/** A Debian package's name, as apt takes it: what a `packages` operation and a monitor `updates` plan name. */
export const APT_PACKAGE_PATTERN = /^[a-z0-9][a-z0-9+.-]{1,62}$/;

/**
 * 2.70.0: an RPM package's name, as dnf takes it (`NetworkManager`, `perl-Text-Tabs+Wrap`): what a monitor `updates`
 * plan names on the RHEL family. Every apt name fits it too.
 */
export const RPM_PACKAGE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$/;

export const SERVER_COMMAND_PURPOSES = [
  'validate',
  'reload',
  'install',
  'remove',
  'start',
  'stop',
  'restart',
  'enable',
  'link',
  'issue',
  'firewall',
  'other',
] as const;

/**
 * One step of a change set, exactly as it runs. `file`: `before` is the live text (null when new) and `beforeHash` its
 * SHA-256, which apply checks on the Server before writing; `after` is null when the file goes; `diff` is unified with
 * three lines of context. `command`: an argv, run as `sudo -n -- <argv>` when `sudo` (never a shell string under sudo).
 */
export type ServerOperation =
  | {
      kind: 'file';
      path: string;
      owner: string;
      group: string;
      mode: string; // '0644'
      before: string | null;
      beforeHash: string | null;
      after: string | null;
      diff: string;
      drift: ManagedDrift | null;
    }
  | { kind: 'command'; argv: string[]; sudo: boolean; why: (typeof SERVER_COMMAND_PURPOSES)[number] }
  | { kind: 'packages'; install: string[]; remove: string[]; sources: string[] };

export const SERVER_CHANGE_WARNINGS = [
  'handEditedOverwritten',
  'foreignFile',
  'packagesStay', // a revert never uninstalls
  'dataStays', // removing a service keeps its data
  'dnsNotHere',
  'acmeNeedsPort80',
  'appUserSudo', // the app's user has passwordless sudo: a bug in the app can run commands as root
  'sshRestricted', // the SSH rule allows only some sources: teammates elsewhere may lose access
  'firewallInactive',
  // 2.38.0 (deploy Phase 4 plan §3.4): the backup folder's disk has less free space than twice the last dump.
  'backupDiskLow',
  // 2.61.0 (monitor applet design §4.9): a kernel or libc is among the updates, so the server needs a reboot after;
  // other Servers serve the same Project environment, so reboot them one at a time.
  'rebootAfter',
  'rebootOneAtATime',
  // 2.67.0 (WP 15.28): a restore loses what the database holds since the dump's time (after first dumping it as it is
  // now); a newer dump of the backup is there, and the user chose this older one; the app shows its maintenance page
  // while the restore runs.
  'restoreLosesChanges',
  'restoreOlderDump',
  'restoreAppDown',
] as const;
export type ServerChangeWarning = (typeof SERVER_CHANGE_WARNINGS)[number];

export const SERVER_OPERATIONS_MAX = 200;
export const SERVER_ARGV_MAX = 64;
export const SERVER_ARG_MAX_BYTES = 4096;
/** A managed file's text, before or after, and its diff. */
export const SERVER_FILE_MAX_BYTES = 256 * 1024;

/** The rung a change set's approval walks: deploy's ladder, its source, and the team floor that set it. */
export interface DeployRungInfo {
  rung: Rung;
  source: RungSource;
  team: TeamOrigin | null;
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A user or group name inserted into a file or an `install -o`. */
const UNIX_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;

export const ManagedDriftSchema = z.enum(MANAGED_DRIFTS);
export const ServerChangeWarningSchema = z.enum(SERVER_CHANGE_WARNINGS);

export const ManagedPathSchema = z
  .string()
  .max(256)
  .refine((path) => MANAGED_PATH_PATTERNS.some((pattern) => pattern.test(path)), 'Not a managed path');

const fileText = utf8Text(SERVER_FILE_MAX_BYTES, 'A managed file');

export const ServerOperationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('file'),
    path: ManagedPathSchema,
    owner: z.string().regex(UNIX_NAME),
    group: z.string().regex(UNIX_NAME),
    mode: z.string().regex(/^0[0-7]{3}$/),
    before: fileText.nullable(),
    beforeHash: Sha256HexSchema.nullable(),
    after: fileText.nullable(),
    diff: utf8Text(SERVER_FILE_MAX_BYTES, 'A diff'),
    drift: ManagedDriftSchema.nullable(),
  }),
  z.object({
    kind: z.literal('command'),
    argv: z
      .array(
        utf8Text(SERVER_ARG_MAX_BYTES, 'An argument').refine(
          (arg) => !hasControl(arg),
          'An argument may not contain control characters',
        ),
      )
      .min(1)
      .max(SERVER_ARGV_MAX),
    sudo: z.boolean(),
    why: z.enum(SERVER_COMMAND_PURPOSES),
  }),
  z.object({
    kind: z.literal('packages'),
    install: z.array(z.string().regex(APT_PACKAGE_PATTERN)).max(100),
    remove: z.array(z.string().regex(APT_PACKAGE_PATTERN)).max(100),
    sources: z.array(z.string().regex(/^ppa:[a-z0-9][a-z0-9.-]*\/[a-z0-9][a-z0-9.+-]*$/)).max(10),
  }),
]);

export const DeployRungInfoSchema = z.object({
  rung: RungSchema,
  source: RungSourceSchema,
  team: TeamOriginSchema.nullable(),
});
