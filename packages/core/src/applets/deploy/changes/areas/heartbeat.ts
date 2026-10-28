import { randomBytes } from 'node:crypto';

import { withBrand } from '@suite/brand';
import {
  BACKUP_SLUG_PATTERN,
  HEARTBEAT_EVERY_MINUTES,
  HeartbeatUrlSchema,
  suiteError,
  type ServerChangeRequest,
  type Server,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import type { AreaInput, AreaModule, AreaPlan, PlannedOperation, SecretFile } from '../area';
import { secretsDigest } from '../hash';
import { parseManaged } from '../header';
import type { LiveFile } from '../read';
import { checked, command, fillTemplate, rootFile, template, unsafeValue } from '../templates';
import { heartbeatOf, pingAfter } from './backup';
import { pathsOf as backupPathsOf, unitOf as backupUnitOf } from './backup-read';
import { heartbeatPaths, heartbeatUnitOf } from './heartbeat-read';

// Heartbeats (deploy Phase 4 plan §3.5, DEPLOY-42; review focus 5): a ping the Server's own systemd sends to a URL the
// user chose (a Healthchecks.io check, or any https URL), every few minutes on a timer, after a backup ends, or both.
// The units run curl as a throwaway user (DynamicUser), which reads the URL from a credential systemd loads from a
// root-only file; after a backup, the backup's service pings the heartbeat on success (OnSuccess=) and its `-fail`
// unit, whose file holds `<url>/fail`, on failure (OnFailure=, Healthchecks.io's failure ping; another service can
// ignore it).
//
// The URL is a secret: deploy.heartbeats.setUrl takes it once and the core keeps it encrypted (`heartbeat:<slug>`).
// The area renders the units, which name only the file, and hands the engine that file's text (`secretFiles`): the
// engine binds a salted digest of the URL into the hash and writes the file over stdin before the job (plan.ts,
// jobs/secrets.ts), so no change set, diff, job log, record or hash holds it. The URL is checked again here, where it
// meets curl's config line, and refused (`unsafeValue`), never escaped. Undo is the job's own revert, and `remove`: the
// timer off first, the units, the backup it followed rendered without it, systemd reloaded, then the files once the
// job ended well. Send a test ping starts the service and waits for curl, so a URL that fails is the job's failure.
//
// A Replace sends the new URL before its install is approved, and may never be (review of #416). So once a job that
// wrote the file succeeds, the core keeps a salted digest of its URL (`heartbeat-applied:<slug>`, keepOnSuccess), and
// a remove forgets it, and the URL with it (2.41.0); a test ping names where the Server pings only while the URL the
// core holds is that one.

type HeartbeatRequest = Extract<ServerChangeRequest, { area: 'heartbeat' }>;
type Install = Extract<HeartbeatRequest, { action: 'install' }>;

/** The store key of a heartbeat's URL. */
export const heartbeatKey = (slug: string) => `heartbeat:${slug}` as const;

/** The store key of the digest of the URL a heartbeat's last succeeded job wrote. */
export const heartbeatAppliedKey = (slug: string) => `heartbeat-applied:${slug}` as const;

/** A URL as the core keeps it once a job wrote it: `<salt>:<digest>`, salted so equal URLs don't look alike. */
const appliedDigest = (url: string, salt = randomBytes(16).toString('hex')): string =>
  `${salt}:${secretsDigest(new Map([['url', url]]), salt)}`;

/** Whether `kept` is the digest of `url`: the Server pings the URL the core holds. */
function isApplied(url: string, kept: string | undefined): boolean {
  const salt = kept?.split(':')[0];
  return salt !== undefined && salt !== '' && kept === appliedDigest(url, salt);
}

/** Healthchecks.io's failure ping: `/fail` at the end of the URL's path, its query kept. */
export function failUrl(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = `${parsed.pathname.replace(/\/$/, '')}/fail`;
  return parsed.toString();
}

/** A URL the core holds, as curl's config line takes it: the contract's check again, for a URL in an older store. */
function checkedUrl(url: string): URL {
  if (!HeartbeatUrlSchema.safeParse({ secret: url, onMyNetwork: true }).success) throw unsafeValue('url');
  return new URL(url);
}

/** Where the Server pings: `host:port`, never the path that names the check. */
const reachOf = (url: URL): string => `${url.hostname}:${url.port || '443'}`;

const configLine = (url: string): string => `url = "${url}"\n`;

const notFound = (slug: string, server: Server) =>
  suiteError('NOT_FOUND', `No heartbeat ${slug} on ${server.name}`);

/** A live file the area changes or removes: anything but nothing there. */
const present = (live: LiveFile | undefined): boolean => live !== undefined && live.kind !== 'absent';

/** The backups whose live service pings `slug` after it ends. */
function backupsPinging(slug: string, live: ReadonlyMap<string, LiveFile>): string[] {
  const prefix = `/etc/systemd/system/${backupUnitOf('')}`;
  return [...live].flatMap(([path, file]) => {
    if (!path.startsWith(prefix) || !path.endsWith('.service') || heartbeatOf(file) !== slug) return [];
    const backup = path.slice(prefix.length, -'.service'.length);
    return BACKUP_SLUG_PATTERN.test(backup) ? [backup] : [];
  });
}

/** Each backup that pings `slug` now and shouldn't, rendered without it; and `after`'s, rendered with it. */
function backupUnits(slug: string, after: string | null, { live, server }: AreaInput<HeartbeatRequest>) {
  return [
    ...backupsPinging(slug, live)
      .filter((backup) => backup !== after)
      .map((backup) => ({ backup, heartbeat: null })),
    ...(after === null ? [] : [{ backup: after, heartbeat: slug }]),
  ]
    .sort((a, b) => a.backup.localeCompare(b.backup))
    .map(({ backup, heartbeat }) =>
      pingAfter(backup, live.get(backupPathsOf(backup).service), heartbeat, server),
    );
}

function install(request: Install, slug: string, input: AreaInput<HeartbeatRequest>): AreaPlan {
  const { server, live, secrets } = input;
  const url = secrets?.get(heartbeatKey(slug));
  if (url === undefined)
    throw refusal(
      'INVALID_INPUT',
      'heartbeatUrlMissing',
      `Heartbeat ${slug} on ${server.name} has no URL yet`,
      'Set its URL on the Heartbeats tab, then try again.',
    );
  const reach = reachOf(checkedUrl(url));
  const every = HEARTBEAT_EVERY_MINUTES.find((minutes) => minutes === request.every) ?? null;
  if (request.every !== undefined && every === null) throw unsafeValue('every');
  const after = request.after === undefined ? null : checked('after', request.after, BACKUP_SLUG_PATTERN);
  if (every === null && after === null) throw unsafeValue('every');
  const paths = heartbeatPaths(slug);
  const unit = (conf: string, what: string) =>
    fillTemplate(template('heartbeat.service'), { slug, conf, what });
  const timer = `${heartbeatUnitOf(slug)}.timer`;
  const timerLive = live.get(paths.timer)?.kind === 'file';
  const secretFiles: SecretFile[] = [{ path: paths.conf, text: configLine(url) }];
  // The failure URL as URL serialized it, checked as the URL was before it meets curl's config line.
  if (after !== null)
    secretFiles.push({ path: paths.failConf, text: configLine(checkedUrl(failUrl(url)).href) });
  const operations: PlannedOperation[] = [
    // Off first: systemctl disables a timer only while its file is there.
    ...(every === null && timerLive ? [command('stop', 'systemctl', 'disable', '--now', timer)] : []),
    rootFile(paths.service, unit(paths.conf, after === null ? 'a ping' : `a ping after backup ${after}`)),
    ...(after !== null
      ? [rootFile(paths.fail, unit(paths.failConf, `a failure ping after backup ${after}`))]
      : present(live.get(paths.fail))
        ? [rootFile(paths.fail, null)]
        : []),
    ...(every !== null
      ? [rootFile(paths.timer, fillTemplate(template('heartbeat.timer'), { slug, every: String(every) }))]
      : present(live.get(paths.timer))
        ? [rootFile(paths.timer, null)]
        : []),
    ...backupUnits(slug, after, input),
    command('reload', 'systemctl', 'daemon-reload'),
    ...(every === null
      ? []
      : [
          command('enable', 'systemctl', 'enable', '--now', timer),
          // A timer that was running keeps its old interval until it starts again.
          ...(timerLive ? [command('restart', 'systemctl', 'restart', timer)] : []),
        ]),
  ];
  return {
    riskClass: 'write',
    operations,
    serverReaches: [reach],
    secretFiles,
    // A heartbeat that no longer follows a backup has no failure ping.
    dropSecrets: after === null ? [paths.failConf] : [],
    keepOnSuccess: [{ key: heartbeatAppliedKey(slug), value: appliedDigest(url) }],
  };
}

export const heartbeat: AreaModule<HeartbeatRequest> = {
  reads(request) {
    const slug = checked('slug', request.slug, BACKUP_SLUG_PATTERN);
    const paths = heartbeatPaths(slug);
    const secrets = [heartbeatKey(slug)];
    if (request.action === 'start')
      return { paths: [paths.service], appUser: false, secrets: [...secrets, heartbeatAppliedKey(slug)] };
    const after =
      request.action === 'install' && request.after !== undefined
        ? [backupPathsOf(checked('after', request.after, BACKUP_SLUG_PATTERN)).service]
        : [];
    return {
      paths: [paths.service, paths.fail, paths.timer, ...after],
      appUser: false,
      backupUnits: true,
      secrets,
    };
  },

  plan(input) {
    const { request, server, live, secrets } = input;
    const slug = checked('slug', request.slug, BACKUP_SLUG_PATTERN);
    if (request.action === 'install') return install(request, slug, input);
    const paths = heartbeatPaths(slug);
    if (request.action === 'start') {
      const service = live.get(paths.service);
      if (!present(service)) throw notFound(slug, server);
      if (service?.kind !== 'file' || parseManaged(service.text) === null)
        throw refusal(
          'INVALID_INPUT',
          'notManaged',
          withBrand(`${paths.service} on ${server.name} isn’t {brand}’s: it doesn’t run it`),
        );
      const url = secrets?.get(heartbeatKey(slug));
      return {
        riskClass: 'execute',
        // Waited for: curl's answer is the job's.
        operations: [command('start', 'systemctl', 'start', `${heartbeatUnitOf(slug)}.service`)],
        // Where it pings only while that's the URL the core holds: after a Replace not applied, it's the one before.
        serverReaches:
          url !== undefined && isApplied(url, secrets?.get(heartbeatAppliedKey(slug)))
            ? [reachOf(checkedUrl(url))]
            : [],
      };
    }
    const followed = backupsPinging(slug, live);
    const units = [paths.service, paths.fail, paths.timer];
    if (!units.some((path) => present(live.get(path))) && followed.length === 0) throw notFound(slug, server);
    return {
      riskClass: 'write',
      operations: [
        // Off first: systemctl disables a timer only while its file is there.
        ...(live.get(paths.timer)?.kind === 'file'
          ? [command('stop', 'systemctl', 'disable', '--now', `${heartbeatUnitOf(slug)}.timer`)]
          : []),
        ...units.map((path) => rootFile(path, null)),
        ...backupUnits(slug, null, input),
        command('reload', 'systemctl', 'daemon-reload'),
      ],
      // The files that hold its URL go once the job ended well: a failed remove leaves a heartbeat that still pings.
      dropSecrets: [paths.conf, paths.failConf],
      // Once it's gone from the Server, the core forgets its URL too, and it leaves the list (review of #416). A setUrl
      // between the apply's check and the job's end is forgotten as well, so the user enters it again.
      keepOnSuccess: [
        { key: heartbeatAppliedKey(slug), value: null },
        { key: heartbeatKey(slug), value: null },
      ],
    };
  },
};
