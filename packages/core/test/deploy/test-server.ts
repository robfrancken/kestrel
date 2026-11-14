import { createHash } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';

import {
  suiteError,
  type DeployHistoryEntry,
  type DeployHistoryOutcome,
  type DeployRepoKey,
} from '@suite/contracts';
import type { SshExecResult, SshProcess, SshSession } from '@suite/ssh';

import type { DeployBackend } from '#core/applets/deploy/backend';
import { ENV_CHANGED_HEADER, ENV_KEYS_HEADER, ENV_WRITE_HEADER } from '#core/applets/deploy/env';
import { CI_READ_HEADER, CI_WRITE_HEADER } from '#core/applets/deploy/ci/remote';
import { CHECKS_HEADER } from '#core/applets/deploy/inspect';
import {
  REPO_HOST_TRUST_HEADER,
  REPO_KEY_CREATE_HEADER,
  REPO_KEY_HEADER,
} from '#core/applets/deploy/repo-key';
import { deployMetaDir, deployRunDir } from '#core/applets/deploy/runner/layout';
import type {
  ReleaseMeta,
  ServerDeployState,
  StageEvent,
  StageHandle,
  StageInput,
  StageOutcome,
} from '#core/applets/deploy/runner/types';
import {
  BACKUP_CHECKS_HEADER,
  BACKUP_LIST_HEADER,
  DUMP_MISSING_EXIT,
  DUMP_READ_HEADER,
} from '#core/applets/deploy/changes/areas/backup-read';
import { HEARTBEAT_LIST_HEADER } from '#core/applets/deploy/changes/areas/heartbeat-read';
import { REBOOT_CANCEL_HEADER, REBOOT_CHECK_HEADER } from '#core/applets/deploy/changes/areas/upkeep-read';
import { READ_HEADER } from '#core/applets/deploy/changes/read';
import { LOGS_HEADER } from '#core/servers/logs/scripts';
import { LOG_HEADER } from '#core/applets/deploy/server';
import { AUDIT_HEADER } from '#core/servers/audit';
import { PROBE_HEADER } from '#core/servers/probe';

// What the contract suite needs to put the fake in place, from test code the app can't import (review of #154).
export { useTestDeployBackend } from '#core/applets/deploy/backend';

// Tests only (the contract suite's core target and the deploy service's own tests; it lives in test/, outside the
// package's exports, so the app can't import it): a fake Server for the deploy service, in place of SSH, WP 15.2's
// runner and its scripts. It keeps each Server path's releases, `current`, lock, history and log in memory, and plays
// each stage as stage.sh does, a step at a time on timers: the same steps and events, the lock taken and kept as
// `prepared` after a prepare (its process gone, as the runner's prepare PID exits at once) and as `activating` after a
// preswitch (several Servers, deploy Phase 2 plan §3.7), the unfinished release removed and the history line written
// when a run ends, and a cancel that ends the running step. Its "scripts" are the stage inputs as JSON, which only it
// reads. It answers the service's own commands (checks and log reads), the Server probe, the change-set engine's read,
// the backup area's checks and listing, and the heartbeats' listing, by their header line: every Server is Ubuntu
// 24.04 with PHP 8.3, nginx and passwordless sudo, and none of {applet.deploy}'s managed files yet. It answers the audit's script too (deploy Phase 4
// plan §3.3). The `.env` key editor and the deploy key (deploy Phase 2 plan §3.6) work on
// each path's `.env` values, their snapshots as releases go live, and its key, kept in memory; the git host offers one
// ed25519 key (GitHub's published one for github.com). Its logs (deploy Phase 4 plan §3.2) are each path's app log, kept
// in memory, and a line of root's for every other source, all in folders only root can write.

/** A Server path as the fake keeps it. */
export interface FakeDeployFolder {
  releases: ReleaseMeta[]; // newest first
  current: string | null;
  lock: NonNullable<ServerDeployState['lock']> | null;
  /** The other strategy's lock on the same path, which only the test sets. */
  otherLock: NonNullable<ServerDeployState['lock']> | null;
  history: DeployHistoryEntry[]; // newest first
  /** Migrations the database behind this path has run. */
  ran: Set<string>;
  /** Each run's log. */
  logs: Map<string, string>;
  deploys: number;
  /** The `.env` file's values (null: no file), and its values as each release went live. */
  env: Map<string, string> | null;
  envSnapshots: Map<string, Map<string, string>>;
  /** The deploy key's public half, once made. */
  repoKey: DeployRepoKey | null;
  /** The app's laravel.log (deploy Phase 4 plan §3.2). */
  appLog: string;
}

export interface TestDeployServer extends DeployBackend {
  folder(serverId: string, path: string): FakeDeployFolder;
  /** The hosts (as known_hosts names them) the Server's SSH user trusts. */
  knownHosts(serverId: string): Set<string>;
  /** Drops every connection following the run's stages: their events end with a retryable CONNECTION_LOST. */
  drop(deployId: string): void;
  /** The archive an upload sent into the run folder on that Server (deploy Phase 2 plan PR 18). */
  uploaded(serverId: string, deployId: string): Buffer | undefined;
  /**
   * Push-to-deploy on that Server (deploy Phase 4 plan §3.6): the SSH user's authorized_keys lines, and the deploy
   * script installed for each environment.
   */
  ci(serverId: string): FakeCi;
  /** The log follows running on that Server (deploy Phase 4 plan §3.2). */
  following(serverId: string): number;
}

export interface FakeCi {
  keys: string[];
  scripts: Map<string, string>;
}

/** The Server's host key, which a push-to-deploy workflow pins. */
export const FAKE_HOST_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';

export interface TestDeployServerOptions {
  /** How long each step takes. */
  stepMs?: number;
  /**
   * A step to fail, with its exit code; `serverId` is the Server the stage runs on. With `timeout`, the stage's
   * watchdog stops it there instead.
   */
  failAt?: (
    input: StageInput,
    serverId: string,
  ) => { step: string; exitCode: number; timeout?: boolean } | null;
  /** Whether uploading a script to the Server fails (once per call). */
  failUpload?: (input: StageInput, serverId: string) => boolean;
  /** Holds a stage before its first step until the promise settles, or until the stage is cancelled. */
  hold?: (input: StageInput, serverId: string) => Promise<void> | null;
  /** The migration preview fails with this message (the database refused, say). */
  previewError?: string;
  /** Holds an upload until the promise settles, or until its signal aborts it (a cancel). */
  holdUpload?: (deployId: string) => Promise<void> | null;
  /** Holds a log follow's process until the promise settles (deploy Phase 4 plan §3.2). */
  holdFollow?: () => Promise<void> | null;
}

/** The pending migrations the fake's Laravel app has: the second one is destructive. */
export const FAKE_MIGRATIONS = [
  {
    name: '2026_10_01_000000_create_orders_table',
    statements: [
      {
        sql: 'create table `orders` (`id` bigint unsigned not null auto_increment primary key, `total` int not null)',
        bindings: [],
      },
    ],
  },
  {
    name: '2026_10_19_000000_drop_legacy_carts_table',
    statements: [{ sql: 'drop table `legacy_carts`', bindings: [] }],
  },
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const pad = (n: number): string => String(n).padStart(2, '0');

/** The script of `bash -c '<script>'`, as the service sends it (remote.ts). */
const unwrap = (command: string): string =>
  command.startsWith("bash -c '") ? command.slice("bash -c '".length, -1).replace(/'\\''/g, "'") : command;

/** The value of `NAME='…'` in a script the service built (shellQuote of a plain value). */
const quoted = (script: string, name: string): string =>
  new RegExp(`${name}='((?:[^']|'\\\\'')*)'`).exec(script)?.[1]?.replace(/'\\''/g, "'") ?? '';

/** A stage's events as they come, readable from any offset (attach), and its readers' wake-ups. */
interface Played {
  events: StageEvent[];
  readers: Set<() => void>;
  /** Bumped by drop(): readers from before it end with CONNECTION_LOST. */
  generation: number;
  pid: number;
  cancel(): Promise<void>;
}

class Stopped extends Error {
  constructor(
    readonly how: 'cancelled' | 'failed' | 'locked' | 'timeout',
    readonly exitCode: number | null = null,
  ) {
    super(how);
  }
}

export function createTestDeployServer(options: TestDeployServerOptions = {}): TestDeployServer {
  const stepMs = options.stepMs ?? 8;
  const folders = new Map<string, FakeDeployFolder>();
  const cis = new Map<string, FakeCi>();
  const ci = (serverId: string): FakeCi => {
    let found = cis.get(serverId);
    if (!found) cis.set(serverId, (found = { keys: [], scripts: new Map() }));
    return found;
  };
  const sessions = new WeakMap<SshSession, string>();
  /** Each stage played, by `<serverId>:<runDir>/<stage>`: its events so far, for attach. */
  const playedStages = new Map<string, Played>();
  /** Each upload's archive, by `<serverId>:<deployId>`. */
  const archives = new Map<string, Buffer>();
  let pids = 1000;

  const folder = (serverId: string, path: string): FakeDeployFolder => {
    const key = `${serverId}\u0000${path}`;
    let found = folders.get(key);
    if (!found) {
      found = {
        releases: [],
        current: null,
        lock: null,
        otherLock: null,
        history: [],
        ran: new Set(),
        logs: new Map(),
        deploys: 0,
        env: null,
        envSnapshots: new Map(),
        repoKey: null,
        appLog: '[2026-10-28 09:00:00] production.INFO: Order 1042 paid\n',
      };
      folders.set(key, found);
    }
    return found;
  };

  const serverOf = (session: SshSession): string => {
    const id = sessions.get(session);
    if (id === undefined) throw new Error('Not a session of the fake deploy server');
    return id;
  };

  const releaseIdFor = (f: FakeDeployFolder, sha: string): string => {
    for (let at = Date.now(); ; at += 1000) {
      const d = new Date(at);
      const id =
        `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-` +
        `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${sha.slice(0, 7)}`;
      if (!f.releases.some((release) => release.releaseId === id)) return id;
    }
  };

  /** Plays one stage, as stage.sh runs it. */
  function play(serverId: string, input: StageInput): StageHandle {
    const f = folder(serverId, input.path);
    const { recipe, deployId } = input;
    const played: Played = { events: [], readers: new Set(), generation: 0, pid: ++pids, cancel: () => done };
    const runDir = deployRunDir(input.path, input.strategy, deployId);
    playedStages.set(`${serverId}:${runDir}/${input.stage}`, played);
    let cancelled = false;
    let stop = (): void => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const push = (event: StageEvent): void => {
      played.events.push(event);
      for (const wake of played.readers) wake();
    };
    const now = (): string => new Date().toISOString();
    const output = (stepId: string | null, text: string): void => {
      f.logs.set(deployId, (f.logs.get(deployId) ?? '') + text);
      push({ type: 'output', stepId, text });
    };
    let running: string | null = null;
    let lockHeld = false;
    let newRelease: string | null = null;
    let releaseId = input.releaseId;
    let sha = input.sha;
    let live = false;
    const previous = f.current;
    const fail = options.failAt?.(input, serverId) ?? null;

    const step = async (id: string, body?: () => void | Promise<void>): Promise<void> => {
      if (cancelled) throw new Stopped('cancelled');
      running = id;
      push({ type: 'step', id, state: 'running', at: now(), exitCode: null });
      await body?.();
      await sleep(stepMs);
      if (cancelled) throw new Stopped('cancelled');
      if (fail?.step === id) {
        if (fail.timeout) throw new Stopped('timeout');
        output(id, `${id} failed\nerror: exit ${fail.exitCode}\n`);
        throw new Stopped('failed', fail.exitCode);
      }
      push({ type: 'step', id, state: 'ok', at: now(), exitCode: 0 });
      running = null;
    };
    const lines = async (list: string, commands: readonly string[]): Promise<void> => {
      for (const [index, command] of commands.entries())
        await step(`${list}:${index + 1}`, () => output(`${list}:${index + 1}`, `$ ${command}\nok\n`));
    };
    const lock = (state: 'preparing' | 'activating') =>
      step('lock', () => {
        if (f.lock !== null && f.lock.deployId !== deployId) throw new Stopped('locked', 75);
        f.lock = { deployId, by: input.by, state, since: now(), pid: ++pids, alive: true, releaseId };
        lockHeld = true;
      });
    /** As stage.sh's deploy_env_snapshot, once a release stays live. */
    const snapshot = (id: string): void => {
      if (f.env) f.envSnapshots.set(id, new Map(f.env));
    };
    const switchTo = (id: string) =>
      step('switch', () => {
        f.current = id;
        const release = f.releases.find((r) => r.releaseId === id);
        if (release) release.activatedAt = now();
        // As stage.sh's deploy_switch: the release records its migrations as it goes live, none on a Server that
        // doesn't run them.
        if (release && input.stage !== 'rollback')
          release.migrationsRan =
            recipe.migrate !== null && input.migrate !== false ? input.migrationCount : 0;
        live = true;
        output('switch', `current → releases/${id}\n`);
      });
    // Activate in its three parts, which preswitch and switch share, as script.ts builds them.
    const resume = (): void => {
      if (f.lock?.deployId !== deployId) throw new Stopped('locked', 75);
      lockHeld = true;
      Object.assign(f.lock, { state: 'activating', waiting: false });
    };
    const beforeSwitch = async (): Promise<void> => {
      if (recipe.migrate && input.migrate !== false)
        await step('migrate', () => {
          const pending = FAKE_MIGRATIONS.filter((m) => !f.ran.has(m.name));
          output(
            'migrate',
            `$ ${recipe.migrate?.run ?? ''}\n${pending.map((m) => `  ${m.name} DONE\n`).join('')}`,
          );
          for (const m of pending) f.ran.add(m.name);
        });
      await lines('beforeSwitch', recipe.beforeSwitch);
    };
    const fromSwitch = async (): Promise<void> => {
      await switchTo(releaseId ?? '');
      await lines('afterSwitch', recipe.afterSwitch);
      if (recipe.healthCheck)
        await step('health', () => output('health', `GET ${recipe.healthCheck?.url ?? ''} 200\n`));
      snapshot(releaseId ?? '');
      await step('prune', () => {
        const keep = new Set(f.releases.slice(0, recipe.keepReleases).map((r) => r.releaseId));
        f.releases = f.releases.filter(
          (r) => keep.has(r.releaseId) || r.releaseId === f.current || r.releaseId === previous,
        );
      });
      await step('unlock', () => {
        f.lock = null;
        lockHeld = false;
      });
    };

    /** The new release of `sha`, as stage.sh's deploy_new_release and deploy_record_release make it. */
    const prepareRelease = (): void => {
      releaseId = releaseIdFor(f, sha ?? '');
      newRelease = releaseId;
      if (f.lock) f.lock.releaseId = releaseId;
      f.releases.unshift({
        releaseId,
        sha,
        branch: input.branch,
        deployId,
        by: input.by,
        preparedAt: now(),
        activatedAt: null,
        migrationsRan: 0,
      });
      push({ type: 'release', releaseId, sha: sha ?? '', previousReleaseId: f.current });
    };

    const stages: Record<StageInput['stage'], () => Promise<void>> = {
      async prepare() {
        await lock('preparing');
        const { upload } = input;
        if (upload) {
          // As stage.sh's deploy_unpack (deploy Phase 2 plan PR 18): exactly the archive the core sent, in place of
          // fetch and checkout.
          await step('upload', () => {
            if (archives.get(`${serverId}:${deployId}`)?.length !== upload.bytes)
              throw new Stopped('failed', 1);
            sha = input.sha;
            push({ type: 'commits', ...upload.commits });
            push({ type: 'upload', bytes: upload.bytes });
            prepareRelease();
          });
        } else {
          await step('fetch', () => {
            sha = createHash('sha1').update(`${input.ref}:${f.deploys++}:${deployId}`).digest('hex');
            const commit = { sha, subject: `Deploy ${input.ref}`, author: input.by, at: now() };
            output('fetch', `${input.ref} → ${sha.slice(0, 7)}\n`);
            push({ type: 'commits', commit, commits: [commit], more: 0 });
          });
          await step('checkout', prepareRelease);
        }
        await step('shared', () =>
          output('shared', recipe.shared.map((p) => `Linked shared/${p}\n`).join('')),
        );
        await lines('build', recipe.build);
        if (recipe.migrate?.preview === 'laravel' && input.migrate !== false)
          await step('pretend', () => {
            const pending = FAKE_MIGRATIONS.filter((m) => !f.ran.has(m.name));
            output('pretend', `${pending.length} pending migrations\n`);
            push(
              options.previewError === undefined
                ? {
                    type: 'migrations',
                    driver: 'mysql',
                    pending,
                    tableMissing: f.ran.size === 0,
                    error: null,
                  }
                : {
                    type: 'migrations',
                    driver: null,
                    pending: [],
                    tableMissing: false,
                    error: options.previewError,
                  },
            );
          });
        newRelease = null;
      },
      async activate() {
        resume();
        await beforeSwitch();
        await fromSwitch();
      },
      async preswitch() {
        resume();
        await beforeSwitch();
      },
      async switch() {
        // As stage.sh (review of #279): only after this deploy's own preswitch ended ok, and never over its own release.
        if (f.lock?.deployId !== deployId) throw new Stopped('locked', 75);
        const before = playedStages.get(`${serverId}:${runDir}/preswitch`)?.events.at(-1);
        if (f.lock.state !== 'activating' || before?.type !== 'stage' || before.outcome.result !== 'ok')
          throw new Stopped('failed', 1);
        resume();
        if (f.current === releaseId) throw new Stopped('failed', 1);
        await fromSwitch();
      },
      async rollback() {
        await lock('activating');
        sha = f.releases.find((r) => r.releaseId === input.ref)?.sha ?? null;
        await switchTo(input.ref);
        await lines('afterSwitch', recipe.afterSwitch);
        if (recipe.healthCheck) await step('health');
        snapshot(input.ref);
        await step('unlock', () => {
          f.lock = null;
          lockHeld = false;
        });
      },
      async script() {
        await lock('activating');
        await lines('steps', recipe.steps);
        await step('unlock', () => {
          f.lock = null;
          lockHeld = false;
        });
      },
    };

    const done = (async () => {
      await sleep(0);
      const held = options.hold?.(input, serverId);
      if (held) await Promise.race([held, stopped]);
      let outcome: StageOutcome;
      try {
        await stages[input.stage]();
        outcome = { result: 'ok', failedStep: null, exitCode: null, revertedTo: null, live };
      } catch (error) {
        const how = error instanceof Stopped ? error.how : 'failed';
        const exitCode = error instanceof Stopped ? error.exitCode : 1;
        if (running !== null && how !== 'locked')
          push({
            type: 'step',
            id: running,
            state: how === 'cancelled' || how === 'timeout' ? 'cancelled' : 'failed',
            at: now(),
            exitCode,
          });
        outcome = {
          result: how,
          failedStep: how === 'failed' ? running : null,
          exitCode: how === 'failed' ? exitCode : null,
          revertedTo: null,
          live,
        };
      }
      // As stage.sh's exit trap: an unfinished release goes, the lock is kept only by a prepare or a preswitch that
      // succeeded (the run goes on in the next stage), and every run that is over writes its history line.
      if (outcome.result !== 'ok' && newRelease !== null)
        f.releases = f.releases.filter((r) => r.releaseId !== newRelease);
      const continues = outcome.result === 'ok' && (input.stage === 'prepare' || input.stage === 'preswitch');
      if (lockHeld && f.lock?.deployId === deployId) {
        if (continues)
          Object.assign(
            f.lock,
            input.stage === 'prepare'
              ? { state: 'prepared', alive: false }
              : { alive: false, waiting: true, since: now() },
          );
        else f.lock = null;
      }
      if (outcome.result !== 'locked' && !continues) {
        const outcomes: Record<string, DeployHistoryOutcome> = { ok: 'succeeded', cancelled: 'cancelled' };
        f.history.unshift({
          deployId,
          kind: input.stage === 'rollback' ? 'rollback' : 'deploy',
          releaseId: input.stage === 'rollback' ? input.ref : releaseId,
          sha,
          branch: input.branch,
          by: input.by,
          startedAt: input.startedAt,
          finishedAt: now(),
          outcome: outcomes[outcome.result] ?? 'failed',
        });
      }
      push({ type: 'stage', outcome });
    })();

    played.cancel = async () => {
      cancelled = true;
      stop();
      await done;
    };
    return follow(played, 0);
  }

  /** A handle reading `played` from event `from` (the fake's log offset counts events). */
  function follow(played: Played, from: number): StageHandle {
    let offset = from;
    const generation = played.generation;
    return {
      pid: played.pid,
      events: (async function* () {
        for (;;) {
          if (played.generation !== generation)
            throw suiteError('CONNECTION_LOST', 'The fake server dropped the connection', {
              retryable: true,
            });
          const event = played.events[offset];
          if (event === undefined) {
            await new Promise<void>((resolve) => {
              const wake = (): void => {
                played.readers.delete(wake);
                resolve();
              };
              played.readers.add(wake);
            });
            continue;
          }
          offset += 1;
          yield event;
          if (event.type === 'stage') return;
        }
      })(),
      offset: () => offset,
      cancel: () => played.cancel(),
    };
  }

  const answer = (stdout: string): SshExecResult => ({ stdout, stderr: '', code: 0 });

  /** The service's checks: everything is there; the path is set up once a deploy ran. */
  function checks(serverId: string, script: string): SshExecResult {
    const marker = quoted(script, 'M');
    const f = folder(serverId, quoted(script, 'P'));
    const fresh = f.releases.length === 0 && f.history.length === 0;
    const say = (id: string, code: string, text = ''): string =>
      `\x1e${marker}\x1f${id}\x1f${code}\x1f${text}\n`;
    return answer(
      [
        say('bash', 'ok', '5.2.21(1)-release'),
        say('git', 'ok', 'git version 2.43.0'),
        say('repository', quoted(script, 'R') === '' ? 'none' : 'ok'),
        say('path', fresh ? 'missing' : 'ok'),
        say('layout', fresh ? 'fresh' : 'ok', String(f.releases.length)),
        say('env', fresh ? 'missing' : 'ok'),
        say('php', 'ok', '8.3.12'),
        say('composer', 'ok', 'Composer version 2.8.1'),
        say('curl', 'ok', 'curl 8.5.0'),
        say('disk', 'ok', '19293184'),
      ].join(''),
    );
  }

  /** The Server probe (servers/probe.ts): Ubuntu 24.04, the SSH user `deploy` with passwordless sudo. */
  function probe(script: string): SshExecResult {
    const marker = quoted(script, 'K');
    const say = (...fields: string[]): string => `\x1e${marker}\x1f${fields.join('\x1f')}\n`;
    return answer(
      [
        say('os.id', 'ubuntu'),
        say('os.version', '"24.04"'),
        say('os.pretty', '"Ubuntu 24.04.1 LTS"'),
        say('uptime', '86400.00'),
        say('load', '0.10 0.20 0.30'),
        say('memory', '4026532 3021000'),
        say('disk', '41152736 30123456'),
        say('uid', '1000'),
        say('home', '/home/deploy'),
        say('sudo.exit', '0'),
        say('sudo.message', ''),
        say('php', '8.3', 'active'),
        say('php.cli', '/usr/bin/php8.3'),
        say('tool', 'nginx', 'nginx version: nginx/1.24.0 (Ubuntu)'),
        say('tool', 'supervisor', '4.2.5'),
      ].join(''),
    );
  }

  /**
   * The audit's script (servers/audit.ts): sshd with keys only, unattended upgrades on, the login's own sudo, sshd and
   * nginx listening, fail2ban off. ufw isn't installed (the probe names no ufw), so the firewall is off.
   */
  function audit(script: string): SshExecResult {
    const marker = quoted(script, 'K');
    const say = (...fields: string[]): string => `\x1e${marker}\x1f${fields.join('\x1f')}\n`;
    return answer(
      [
        say('sshd.read', 'yes'),
        say('sshd', 'port', '22'),
        say('sshd', 'permitrootlogin', 'no'),
        say('sshd', 'passwordauthentication', 'no'),
        say('uu', 'install ok installed'),
        say('periodic', 'APT::Periodic::Update-Package-Lists', '"1";'),
        say('periodic', 'APT::Periodic::Unattended-Upgrade', '"1";'),
        say('sudo', 'deploy', 'yes'),
        say('fail2ban', 'inactive'),
        say('updates', '0'),
        say('foreign', '0'),
        say('ports.root', 'yes'),
        say('port', 'tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))'),
        say('port', 'tcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=2,fd=6))'),
      ].join(''),
    );
  }

  /**
   * The change-set engine's read (changes/read.ts): a Server with none of {applet.deploy}'s files yet, whose deploy
   * paths belong to `deploy` (home /home/deploy, group deploy).
   */
  function read(script: string): SshExecResult {
    const marker = quoted(script, 'K');
    const say = (...fields: string[]): string => `\x1e${marker}\x1f${fields.join('\x1f')}\n`;
    const named = (verb: string) =>
      [...script.matchAll(new RegExp(`^${verb} '([^']+)'$`, 'gm'))].map((match) => match[1] ?? '');
    return answer(
      [
        ...named('one').map((path) => say('file', path, 'absent')),
        ...named('owner').map((path) => say('owner', path, 'deploy', '', '/home/deploy', 'deploy')),
      ].join(''),
    );
  }

  /** The service's log read: `<size>\n<base64 of the chunk>`. */
  function log(serverId: string, script: string): SshExecResult {
    const file = /F='(\/.+)\/\.[^/]+\/runs\/([^/]+)\/log'/.exec(script);
    const from = Number(/tail -c \+(\d+)/.exec(script)?.[1] ?? '1') - 1;
    const max = Number(/head -c (\d+)/.exec(script)?.[1] ?? '0');
    const text = file ? (folder(serverId, file[1] ?? '').logs.get(file[2] ?? '') ?? '') : '';
    const bytes = Buffer.from(text, 'utf8');
    return answer(`${bytes.length}\n${bytes.subarray(from, from + max).toString('base64')}`);
  }

  /** `NAME='…'` at the start of a line of a script the service built. */
  const value = (script: string, name: string): string =>
    new RegExp(`(?:^|\\n)${name}='((?:[^']|'\\\\'')*)'`).exec(script)?.[1]?.replace(/'\\''/g, "'") ?? '';
  const framed = (marker: string, lines: string[][]): string =>
    lines.map((fields) => `\x1e${marker}\x1f${fields.join('\x1f')}\n`).join('');

  /** The deploy path of a `.env` file or deploy key (deploy Phase 2 plan §3.6). */
  const envPath = (file: string): string =>
    file.endsWith('/shared/.env') ? file.slice(0, -'/shared/.env'.length) : file.slice(0, -'/.env'.length);
  const keyPath = (keyFile: string): string => keyFile.replace(/(?:\/\.git)?\/\.[^/]+\/deploy_key$/, '');

  /** A value as env.ts writes it into the file: double-quoted, with \\, \" and \$ escaped. */
  const unquoted = (text: string): string => text.slice(1, -1).replace(/\\(["\\$])/g, '$1');

  /** 43 characters of base64 from a seed: a fingerprint's or an ed25519 key's shape. */
  const base64 = (seed: string): string => createHash('sha256').update(seed).digest('base64').slice(0, 43);
  const known = new Map<string, Set<string>>();
  const knownHosts = (serverId: string): Set<string> => {
    let found = known.get(serverId);
    if (!found) known.set(serverId, (found = new Set()));
    return found;
  };
  const hostFingerprint = (host: string): string =>
    host === 'github.com' ? 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU' : `SHA256:${base64(host)}`;

  function envKeys(serverId: string, script: string): SshExecResult {
    const env = folder(serverId, envPath(value(script, 'F'))).env;
    const marker = value(script, 'M');
    if (env === null) return answer(framed(marker, [['missing', '']]));
    return answer(
      framed(marker, [['exists', ''], ...[...env].map(([name, v]) => ['key', name, v === '' ? '1' : '0'])]),
    );
  }

  function envChanged(serverId: string, script: string): SshExecResult {
    const f = folder(serverId, envPath(value(script, 'F')));
    const marker = value(script, 'M');
    const releaseId = /\/env\/([^/]+)\.keys$/.exec(value(script, 'B'))?.[1];
    const base = releaseId === undefined ? undefined : f.envSnapshots.get(releaseId);
    if (f.env === null) return answer(framed(marker, [['missing', '']]));
    if (base === undefined) return answer(framed(marker, [['nobaseline', '']]));
    const live = f.env;
    const by = f.releases.find((release) => release.releaseId === releaseId)?.deployId ?? '';
    return answer(
      framed(marker, [
        ['baseline', by],
        ...[...live].flatMap(([name, v]) =>
          !base.has(name) ? [['added', name]] : base.get(name) !== v ? [['changed', name]] : [],
        ),
        ...[...base.keys()].filter((name) => !live.has(name)).map((name) => ['removed', name]),
      ]),
    );
  }

  /** The write script, fed its records on stdin: NUL-separated names and values as the file holds them. */
  function envWrite(serverId: string, script: string): SshProcess {
    const stdin = new PassThrough();
    const chunks: Buffer[] = [];
    stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
      stdin.on('end', () => {
        const f = folder(serverId, envPath(value(script, 'F')));
        const fields = Buffer.concat(chunks).toString('utf8').split('\0').slice(0, -1);
        const env = new Map(f.env ?? []);
        for (const name of /^REMOVE=\((.*)\)$/m.exec(script)?.[1]?.match(/[A-Za-z0-9_]+/g) ?? [])
          env.delete(name);
        for (let i = 0; i + 1 < fields.length; i += 2)
          env.set(fields[i] ?? '', unquoted(fields[i + 1] ?? ''));
        f.env = env;
        resolve({ code: 0, signal: null });
      }),
    );
    return { stdin, stdout: Readable.from([]), stderr: Readable.from([]), exited, kill: () => undefined };
  }

  /** Push-to-deploy's read (ci/remote.ts): the SSH user `deploy`, home /home/deploy, with passwordless sudo. */
  function ciRead(serverId: string, script: string): SshExecResult {
    const environment = /\/deploy-([a-z0-9-]+)\.sh$/.exec(value(script, 'S'))?.[1] ?? '';
    const comment = value(script, 'C');
    const { keys, scripts } = ci(serverId);
    const installed = scripts.get(environment);
    return answer(
      framed(value(script, 'M'), [
        ['home', '/home/deploy'],
        ['sudo', 'yes'],
        ...(installed === undefined ? [] : [['script', Buffer.from(installed).toString('base64')]]),
        ...keys.filter((line) => line.endsWith(comment)).map((line) => ['key', line]),
        ['hostkey', `${FAKE_HOST_KEY} root@web-1`],
      ]),
    );
  }

  /** Push-to-deploy's write: the key line then the script on stdin, or with `I` empty both taken away. */
  function ciWrite(serverId: string, script: string): SshProcess {
    const stdin = new PassThrough();
    const chunks: Buffer[] = [];
    stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
      stdin.on('end', () => {
        const fake = ci(serverId);
        const comment = value(script, 'C');
        const environment = value(script, 'E');
        fake.keys = fake.keys.filter((line) => !line.endsWith(comment));
        if (value(script, 'I') === 'yes') {
          const input = Buffer.concat(chunks).toString('utf8');
          const newline = input.indexOf('\n');
          fake.keys.push(input.slice(0, newline));
          fake.scripts.set(environment, input.slice(newline + 1));
        } else fake.scripts.delete(environment);
        resolve({ code: 0, signal: null });
      }),
    );
    return { stdin, stdout: Readable.from([]), stderr: Readable.from([]), exited, kill: () => undefined };
  }

  function repoKey(serverId: string, script: string): SshExecResult {
    const marker = value(script, 'M');
    const key = folder(serverId, keyPath(value(script, 'K'))).repoKey;
    const host = value(script, 'H');
    return answer(
      framed(marker, [
        ...(key
          ? [
              ['pub', key.publicKey],
              ['fingerprint', `256 ${key.fingerprint} ${key.comment} (ED25519)`],
            ]
          : []),
        ...(host === ''
          ? []
          : [
              ['known', knownHosts(serverId).has(value(script, 'HK')) ? '1' : '0'],
              ['hostkey', `256 ${hostFingerprint(host)} ${host} (ED25519)`],
            ]),
      ]),
    );
  }

  function createKey(serverId: string, script: string): SshExecResult {
    const keyFile = value(script, 'K');
    const f = folder(serverId, keyPath(keyFile));
    if (f.repoKey) return { stdout: '', stderr: '', code: 3 };
    const comment = value(script, 'C');
    f.repoKey = {
      publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${base64(`${serverId}${keyFile}`)} ${comment}`,
      fingerprint: `SHA256:${base64(`${serverId}${keyFile}:fingerprint`)}`,
      comment,
    };
    return answer(
      framed(value(script, 'M'), [
        ['pub', f.repoKey.publicKey],
        ['fingerprint', `256 ${f.repoKey.fingerprint} ${comment} (ED25519)`],
      ]),
    );
  }

  function trustHost(serverId: string, script: string): SshExecResult {
    if (value(script, 'FP') !== hostFingerprint(value(script, 'H')))
      return { stdout: '', stderr: '', code: 3 };
    knownHosts(serverId).add(value(script, 'HK'));
    return answer('');
  }

  /** The words of a `NAME=('…' '…')` list the log scripts set. */
  const words = (script: string, name: string): string[] =>
    [
      ...(new RegExp(`(?:^|\\n)${name}=\\(([^\\n]*)\\)`).exec(script)?.[1] ?? '').matchAll(
        /'((?:[^']|'\\'')*)'/g,
      ),
    ].map((match) => (match[1] ?? '').replace(/'\\''/g, "'"));
  const number = (script: string, name: string): number =>
    Number(new RegExp(`(?:^|\\n)${name}=(\\d+)`).exec(script)?.[1] ?? '0');
  /** A log's text: the app's from its path's folder, else one line of root's. */
  const logText = (serverId: string, file: string): string => {
    const app = /^(.+?)(?:\/current)?\/storage\/logs\/laravel(?:-[\d-]+)?\.log$/.exec(file);
    if (app) return folder(serverId, app[1] ?? '').appLog;
    return file.includes('access')
      ? '203.0.113.7 - - [28/Oct/2026:09:00:00 +0000] "GET /up HTTP/1.1" 200 2\n'
      : `[28-Oct-2026 09:00:00] NOTICE: ${file.slice(file.lastIndexOf('/') + 1)}\n`;
  };
  const follows = new Map<string, number>();

  /** The log check and reads (logs.sh): the app's log, root's sources stat'ed, and a window as logs_read cuts it. */
  function logs(serverId: string, script: string): SshExecResult {
    const marker = value(script, 'LOGS_MARKER');
    if (script.trimEnd().endsWith('logs_check')) {
      const dir = value(script, 'LOGS_APP_DIR');
      const app = Buffer.byteLength(logText(serverId, `${dir}/laravel.log`));
      const stat = words(script, 'LOGS_STAT').slice(4);
      const lines = [['app', 'laravel.log', String(app)]];
      if (stat.length > 0) lines.push(['root', '1'], ['hardlinks', '1']);
      for (const entry of stat)
        lines.push([
          'stat',
          entry.endsWith('.log')
            ? `${entry} root root 640 1 ${Buffer.byteLength(logText(serverId, entry))} regular file`
            : `${entry} root root 755 2 4096 directory`,
        ]);
      return answer(framed(marker, lines));
    }
    const [, , from = '+1', , file = ''] = words(script, 'LOGS_READ');
    const start = Number(from.slice(1)) - 1;
    const window = Buffer.from(logText(serverId, file), 'utf8').subarray(
      start,
      start + number(script, 'LOGS_BYTES'),
    );
    // As awk reads the window with the newline the shell adds: an empty last record means the window ended on a line's
    // end; otherwise a window that stops before the file's end leaves its unfinished last line out.
    const records = `${window.toString('utf8')}\n`.split('\n');
    records.pop();
    if (records.at(-1) === '' || number(script, 'LOGS_EARLY') === 1) records.pop();
    let first = number(script, 'LOGS_SKIP') === 1 ? 1 : 0;
    first = Math.max(first, records.length - number(script, 'LOGS_LINES'));
    const dropped = records.slice(0, first).reduce((sum, record) => sum + Buffer.byteLength(record) + 1, 0);
    const cut = number(script, 'LOGS_CUT');
    return {
      stdout: records
        .slice(first)
        .map((record) => `${Buffer.from(record).subarray(0, cut).toString('utf8')}\n`)
        .join(''),
      stderr: framed(marker, [
        ['from', String(dropped)],
        ['status', '0'],
      ]),
      code: 0,
    };
  }

  /** A follow (logs_follow): one new line, then nothing until the core ends stdin or kills it. */
  function followLog(serverId: string): SshProcess {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    follows.set(serverId, (follows.get(serverId) ?? 0) + 1);
    let done!: (exit: { code: number | null; signal: string | null }) => void;
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => (done = resolve));
    let ended = false;
    const end = (exit: { code: number | null; signal: string | null }) => {
      if (ended) return;
      ended = true;
      follows.set(serverId, (follows.get(serverId) ?? 1) - 1);
      stdout.end();
      done(exit);
    };
    setTimeout(() => {
      if (!ended) stdout.write('production.INFO: followed\n');
    }, 5);
    stdin.on('finish', () => end({ code: 0, signal: null }));
    stdin.resume();
    return {
      stdin,
      stdout,
      stderr: Readable.from([]),
      exited,
      kill: () => end({ code: null, signal: 'KILL' }),
    };
  }

  return {
    folder,
    knownHosts,
    ci,

    drop(deployId) {
      for (const [key, played] of playedStages)
        if (key.includes(`/runs/${deployId}/`)) {
          played.generation += 1;
          for (const wake of played.readers) wake();
        }
    },

    // A jump host is a host of its own here: its push-to-deploy line is kept apart from the Server's (2.69.0).
    openHop(serverId, hop, origin, signal) {
      return this.open(`${serverId}~hop${hop}`, origin, signal);
    },

    open(serverId) {
      const session: SshSession = {
        exec: (command) => {
          const script = unwrap(command);
          if (script.startsWith(CHECKS_HEADER)) return Promise.resolve(checks(serverId, script));
          if (script.startsWith(LOG_HEADER)) return Promise.resolve(log(serverId, script));
          if (script.startsWith(PROBE_HEADER)) return Promise.resolve(probe(script));
          if (script.startsWith(AUDIT_HEADER)) return Promise.resolve(audit(script));
          if (script.startsWith(READ_HEADER)) return Promise.resolve(read(script));
          // No database engine, backup timer or heartbeat yet (deploy Phase 4 plan §3.4, §3.5): nothing to report.
          if (
            script.startsWith(BACKUP_CHECKS_HEADER) ||
            script.startsWith(BACKUP_LIST_HEADER) ||
            script.startsWith(HEARTBEAT_LIST_HEADER)
          )
            return Promise.resolve(answer(''));
          // A server's upkeep (monitor applet design §4.9): its kernel and nginx running, and no reboot scheduled.
          if (script.startsWith(REBOOT_CHECK_HEADER)) {
            const marker = quoted(script, 'K');
            const say = (...fields: string[]) => `\x1e${marker}\x1f${fields.join('\x1f')}\n`;
            return Promise.resolve(answer(say('kernel', '6.8.0-50-generic') + say('unit', 'nginx.service')));
          }
          if (script.startsWith(REBOOT_CANCEL_HEADER))
            return Promise.resolve({ stdout: '', stderr: '', code: 3 });
          if (script.startsWith(ENV_KEYS_HEADER)) return Promise.resolve(envKeys(serverId, script));
          if (script.startsWith(ENV_CHANGED_HEADER)) return Promise.resolve(envChanged(serverId, script));
          if (script.startsWith(REPO_KEY_HEADER)) return Promise.resolve(repoKey(serverId, script));
          if (script.startsWith(REPO_KEY_CREATE_HEADER)) return Promise.resolve(createKey(serverId, script));
          if (script.startsWith(REPO_HOST_TRUST_HEADER)) return Promise.resolve(trustHost(serverId, script));
          if (script.startsWith(CI_READ_HEADER)) return Promise.resolve(ciRead(serverId, script));
          if (script.startsWith(LOGS_HEADER)) return Promise.resolve(logs(serverId, script));
          return Promise.resolve({ stdout: '', stderr: 'unknown command', code: 127 });
        },
        spawn: (command) => {
          const script = unwrap(command);
          if (script.startsWith(ENV_WRITE_HEADER)) return Promise.resolve(envWrite(serverId, script));
          if (script.startsWith(CI_WRITE_HEADER)) return Promise.resolve(ciWrite(serverId, script));
          if (script.startsWith(LOGS_HEADER))
            return (options.holdFollow?.() ?? Promise.resolve()).then(() => followLog(serverId));
          // No backup has a dump yet (WP 15.28): the read says so.
          if (script.startsWith(DUMP_READ_HEADER))
            return Promise.resolve({
              stdin: new PassThrough(),
              stdout: Readable.from([]),
              stderr: Readable.from([]),
              exited: Promise.resolve({ code: DUMP_MISSING_EXIT, signal: null }),
              kill: () => undefined,
            });
          return Promise.reject(new Error('The fake deploy server runs no other processes'));
        },
        close: () => Promise.resolve(),
      };
      sessions.set(session, serverId);
      return Promise.resolve(session);
    },

    script(input) {
      return {
        stage: input.stage,
        deployId: input.deployId,
        runDir: deployRunDir(input.path, input.strategy, input.deployId),
        path: input.path,
        metaDir: deployMetaDir(input.path, input.strategy),
        marker: input.marker,
        text: JSON.stringify(input),
      };
    },

    uploaded: (serverId, deployId) => archives.get(`${serverId}:${deployId}`),
    following: (serverId) => follows.get(serverId) ?? 0,

    runner: {
      async uploadArchive({ session, runDir, archive, signal }) {
        const held = options.holdUpload?.(runDir.slice(runDir.lastIndexOf('/') + 1));
        if (held)
          await new Promise<void>((resolve, reject) => {
            void held.then(resolve);
            signal?.addEventListener(
              'abort',
              () => reject(suiteError('CANCELLED', 'The upload was cancelled')),
              { once: true },
            );
          });
        const chunks: Buffer[] = [];
        for await (const chunk of archive) chunks.push(chunk as Buffer);
        archives.set(
          `${serverOf(session)}:${runDir.slice(runDir.lastIndexOf('/') + 1)}`,
          Buffer.concat(chunks),
        );
      },
      upload: ({ session, script }) =>
        options.failUpload?.(JSON.parse(script.text) as StageInput, serverOf(session))
          ? Promise.reject(suiteError('TOOL_FAILED', 'Could not write the script on the server.'))
          : Promise.resolve(),
      start({ session, script }) {
        return Promise.resolve(play(serverOf(session), JSON.parse(script.text) as StageInput));
      },
      attach({ session, runDir, stage, fromOffset }) {
        const played = playedStages.get(`${serverOf(session)}:${runDir}/${stage}`);
        if (!played)
          return Promise.reject(suiteError('NOT_FOUND', 'The server has no record of this deploy stage.'));
        return Promise.resolve(follow(played, fromOffset));
      },
      read({ session, path }) {
        const f = folder(serverOf(session), path);
        return Promise.resolve({
          current: f.current,
          releases: structuredClone(f.releases),
          lock: f.lock && { ...f.lock },
          otherLock: f.otherLock && { ...f.otherLock },
          history: structuredClone(f.history),
        });
      },
      cleanup({ session, path, deployId, releaseId, lock }) {
        const f = folder(serverOf(session), path);
        const held = f.lock;
        if (lock && (held?.deployId !== deployId || held.state !== lock.state || held.since !== lock.since))
          return Promise.resolve(false);
        if (held?.deployId === deployId) f.lock = null;
        if (releaseId !== null && f.current !== releaseId)
          f.releases = f.releases.filter((r) => r.releaseId !== releaseId);
        return Promise.resolve(true);
      },
    },
  };
}
