import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import {
  DEFAULT_SAFETY_LADDER,
  effectivePolicy,
  ServerChangeSetSchema,
  ServerManagedStateSchema,
  suiteError,
  type ApprovalRequest,
  type EnvironmentTag,
  type FirewallRule,
  type PreviewRegistration,
  type Project,
  type ServerDraft,
  type RiskClass,
  type ServerChangeRequest,
  type ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { AREAS } from '#core/applets/deploy/changes/areas';
import { heartbeat } from '#core/applets/deploy/changes/areas/heartbeat';
import { stampHeader } from '#core/applets/deploy/changes/header';
import { changeSetHash } from '#core/applets/deploy/changes/hash';
import type { AreaInput, AreaModule, AreaModules } from '#core/applets/deploy/changes/area';
import { createServerChanges, type ServerChangesDeps } from '#core/applets/deploy/changes/plan';
import { READ_HEADER } from '#core/applets/deploy/changes/read';
import { managedName } from '#core/applets/deploy/changes/templates';
import type { JobStart } from '#core/applets/deploy/jobs/jobs';
import { SECRET_REMOVE_HEADER, SECRET_WRITE_HEADER } from '#core/applets/deploy/jobs/secrets';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';
import { projectFilePath } from '#core/projects/file';
import { emptyFirewallRead } from '#core/applets/deploy/changes/areas/firewall';
import { parseSshConnection } from '#core/servers/addresses';
import { PROBE_HEADER, probeServer } from '#core/servers/probe';
import { createMemoryStore } from '#core/store/memory';
import { windowA } from '../../runtime/fakes';

// The change-set engine (deploy Phase 2 plan §3.1–§3.3): a change set planned from what the Server has, bound by its
// hash to the approval at its class's rung, and started as a job; Keep live; and the Server page's drift. A fake
// Server answers the probe and the read script from files the test sets; test areas stand in for PRs 10–13's.

const exe = brand.executableName;
const SITE = `/etc/nginx/sites-available/${managedName('/var/www/shop')}.conf`;
const HOOK = `/etc/letsencrypt/renewal-hooks/deploy/${exe}-reload-nginx`;
const CRON = `/etc/cron.d/${managedName('/var/www/shop')}`;
const BODY = 'server {\n    listen 80;\n}\n';
const label = { project: 'Shop', environmentKey: 'staging' };
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** `bash -c '<script>'` as the core sends it. */
const unwrap = (command: string): string =>
  command.startsWith("bash -c '") ? command.slice("bash -c '".length, -1).replace(/'\\''/g, "'") : command;

interface FakeServer {
  files: Map<string, string>;
  links: Set<string>;
  owners: Map<string, string>;
  /** Deploy paths whose owner sudo lets run anything without a password (`sudo -l -U` says NOPASSWD). */
  passwordless: Set<string>;
  privilege: 'sudo' | 'sudoPassword' | 'root';
  os: string;
  scripts: string[];
  /** What `certbot certificates` lists (PR 11), its expiry as certbot prints it. */
  certificates: { name: string; domains: string[]; expiry: string }[];
  /** `hostname -I`, and what each domain resolves to. */
  addresses: string[];
  dns: Map<string, string[]>;
  /** What the core wrote over stdin (a heartbeat's file), and the exit code the next write gets. */
  writes: { script: string; input: string }[];
  writeExit: number;
}

function fakeSession(server: FakeServer): SshSession {
  const frame = (marker: string, ...fields: string[]) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`;
  return {
    exec: (command) => {
      const script = unwrap(command);
      server.scripts.push(script);
      const marker = /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';
      const say = (...fields: string[]) => frame(marker, ...fields);
      if (script.startsWith(PROBE_HEADER)) {
        const [id, version] = server.os.split(' ');
        const out = [
          say('os.id', id ?? ''),
          say('os.version', version ?? ''),
          say('os.pretty', server.os),
          say('uid', server.privilege === 'root' ? '0' : '1000'),
          say('home', '/home/deploy'),
          say('groups', 'deploy sudo'),
          say('sudo.exit', server.privilege === 'sudo' ? '0' : '1'),
          say('sudo.message', server.privilege === 'sudo' ? '' : 'sudo: a password is required'),
          say('php', '8.3', 'active'),
        ];
        return Promise.resolve({ stdout: out.join(''), stderr: '', code: 0 });
      }
      if (script.startsWith(READ_HEADER)) {
        const one = (file: string) =>
          server.links.has(file)
            ? say('file', file, 'link')
            : server.files.has(file)
              ? say('file', file, 'file', Buffer.from(server.files.get(file) ?? '').toString('base64'))
              : say('file', file, 'absent');
        const out: string[] = [];
        for (const [, quoted] of script.matchAll(/^one '([^']+)'$/gm)) out.push(one(quoted ?? ''));
        if (script.includes('for f in')) for (const file of server.files.keys()) out.push(one(file));
        if (script.includes('certbot certificates')) {
          out.push(say('certs', 'ok'));
          for (const c of server.certificates) out.push(say('cert', c.name, c.domains.join(' '), c.expiry));
        }
        if (script.includes('say here')) out.push(say('here', ...server.addresses));
        for (const [, domain = ''] of script.matchAll(/^resolve '([^']+)'$/gm))
          out.push(say('resolves', domain, ...(server.dns.get(domain) ?? [])));
        for (const [, quoted] of script.matchAll(/^owner '([^']+)'$/gm))
          out.push(
            say(
              'owner',
              quoted ?? '',
              server.owners.get(quoted ?? '') ?? '',
              server.passwordless.has(quoted ?? '') ? 'nopasswd' : '',
              // getent's home and `id -gn`'s group: the user's own, as adduser makes them.
              server.owners.has(quoted ?? '') ? `/home/${server.owners.get(quoted ?? '') ?? ''}` : '',
              server.owners.get(quoted ?? '') ?? '',
            ),
          );
        return Promise.resolve({ stdout: out.join(''), stderr: '', code: 0 });
      }
      return Promise.resolve({ stdout: '', stderr: 'unknown', code: 127 });
    },
    spawn: (command) => {
      const script = unwrap(command);
      if (!script.startsWith(SECRET_WRITE_HEADER)) return Promise.reject(new Error('not used'));
      let input = '';
      let done: (code: number) => void = () => undefined;
      const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        done = (code) => resolve({ code, signal: null });
      });
      const stdin = new Writable({
        write(chunk: Buffer, _encoding, next) {
          input += chunk.toString('utf8');
          next();
        },
        final(next) {
          server.writes.push({ script, input });
          done(server.writeExit);
          next();
        },
      });
      return Promise.resolve({
        stdin,
        stdout: Readable.from([]),
        stderr: Readable.from([]),
        exited,
        kill: () => undefined,
      });
    },
    close: () => Promise.resolve(),
  };
}

/** A Server-level test area whose class the test sets: stands in for php, service and firewall. */
function serviceArea(riskClass: {
  value: RiskClass;
}): AreaModule<Extract<ServerChangeRequest, { area: 'service' }>> {
  return {
    reads: () => ({ paths: [], appUser: false }),
    plan: ({ request }) => ({
      riskClass: riskClass.value,
      operations: [{ kind: 'command', argv: ['systemctl', request.action, 'redis-server'], why: 'restart' }],
    }),
  };
}

/** A Project test area: the site's nginx file, run as the app's user, linked, validated and reloaded. */
const siteArea: AreaModule<Extract<ServerChangeRequest, { area: 'site' }>> = {
  reads: () => ({ paths: [SITE, CRON], appUser: true }),
  plan: ({ appUser }) => ({
    riskClass: 'write',
    operations: [
      {
        kind: 'file',
        path: SITE,
        owner: 'root',
        group: 'root',
        mode: '0644',
        body: `# as ${appUser}\n${BODY}`,
      },
      { kind: 'file', path: CRON, owner: 'root', group: 'root', mode: '0644', body: null },
      {
        kind: 'command',
        argv: ['ln', '-sfn', '--', SITE, SITE.replace('-available/', '-enabled/')],
        why: 'link',
      },
      { kind: 'command', argv: ['nginx', '-t'], why: 'validate' },
      { kind: 'command', argv: ['systemctl', 'reload', 'nginx'], why: 'reload' },
    ],
    warnings: ['dnsNotHere'],
    serverReaches: ['acme-v02.api.letsencrypt.org'],
  }),
  expected: ({ appUser }) => [
    {
      kind: 'file',
      path: SITE,
      owner: 'root',
      group: 'root',
      mode: '0644',
      body: `# as ${appUser}\n${BODY}`,
    },
    { kind: 'file', path: CRON, owner: 'root', group: 'root', mode: '0644', body: '* * * * * deploy true\n' },
  ],
};

const TAGS: Record<string, EnvironmentTag> = { staging: 'staging', production: 'production' };

function setup(options: { areas?: AreaModules; tag?: EnvironmentTag } = {}) {
  const store = createMemoryStore();
  const draft: ServerDraft = {
    name: 'web-1',
    host: 'web-1.example.com',
    port: 22,
    user: 'deploy',
    auth: 'agent',
    keyPath: null,
    jumpHosts: [],
    environment: options.tag ?? 'staging',
    color: null,
    secretPolicy: 'store',
  };
  const server = store.servers.insert(draft);
  const root = mkdtempSync(path.join(tmpdir(), 'deploy-changes-'));
  dirs.push(root);
  const environments = [
    { key: 'staging', name: 'Staging', tag: 'staging' as const },
    { key: 'production', name: 'Production', tag: 'production' as const },
  ];
  mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
  writeFileSync(
    projectFilePath(root),
    JSON.stringify({
      version: 1,
      name: 'Shop',
      environments,
      deploy: {
        recipe: { strategy: 'releases', repository: 'git@github.com:example/shop.git' },
        environments: { staging: { path: '/var/www/shop' }, production: { path: '/var/www/shop-prod' } },
      },
    }),
  );
  const { id: projectId } = store.projects.insert({
    rootPath: root,
    data: {
      name: 'Shop',
      color: null,
      environments,
      detected: {
        laravel: true,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const project = {
    id: projectId,
    name: 'Shop',
    rootPath: root,
    missing: false,
    environments,
  } as unknown as Project;
  for (const environmentKey of ['staging', 'production'])
    store.projectLinks.add({
      projectId,
      environmentKey,
      applet: 'shared',
      kind: 'server',
      targetId: server.id,
    });
  const fake: FakeServer = {
    files: new Map(),
    links: new Set(),
    owners: new Map([['/var/www/shop', 'deploy']]),
    passwordless: new Set(),
    privilege: 'sudo',
    os: 'ubuntu 24.04',
    scripts: [],
    certificates: [],
    addresses: [],
    dns: new Map(),
    writes: [],
    writeExit: 10,
  };
  const urls = new Map<string, string>();
  const previews: PreviewRegistration[] = [];
  const approvals: ApprovalRequest[] = [];
  const starts: JobStart[] = [];
  const approve = { decline: false };
  /** The jobs service fails to start the job (an upload or a start that didn't take). */
  const jobStart = { fail: false };
  let now = Date.parse('2026-10-24T09:00:00.000Z');
  const deps: ServerChangesDeps = {
    store,
    projects: {
      get: (id) =>
        id === projectId ? Promise.resolve(project) : Promise.reject(suiteError('NOT_FOUND', id)),
    },
    protection: {
      effective: (context) =>
        Promise.resolve(
          effectivePolicy({
            tag: 'tag' in context ? context.tag : (TAGS[context.environmentKey] ?? 'local'),
            environment: null,
            personal: DEFAULT_SAFETY_LADDER,
            floor: null,
          }),
        ),
      registerPreview: (preview) => {
        previews.push(preview);
        return { previewId: `pv${previews.length}` };
      },
      requireApproval: (request) => {
        approvals.push(request);
        return approve.decline
          ? Promise.reject(suiteError('PROMPT_CANCELLED', 'Declined'))
          : Promise.resolve({ approvalId: 'ap1' });
      },
    },
    jobs: {
      start: (input) => {
        if (jobStart.fail) return Promise.reject(suiteError('TOOL_FAILED', 'Could not start the job'));
        starts.push(input);
        return Promise.resolve({ jobId: 'job_1' });
      },
    },
    open: () => Promise.resolve(fakeSession(fake)),
    secret: (_serverId, key) => Promise.resolve(urls.get(key) ?? null),
    keep: (_serverId, key, value) => {
      if (value === null) urls.delete(key);
      else urls.set(key, value);
      return Promise.resolve();
    },
    by: 'Ada',
    now: () => new Date(now),
    ...(options.areas ? { areas: options.areas } : {}),
  };
  const changes = createServerChanges(deps);
  const signal = new AbortController().signal;
  return {
    changes,
    fake,
    urls,
    store,
    projectId,
    draft,
    serverId: server.id,
    previews,
    approvals,
    starts,
    approve,
    jobStart,
    advance: (ms: number) => (now += ms),
    plan: (request: ServerChangeRequest) => changes.plan(server.id, request, windowA, signal),
    apply: (changeSetId: string, hash: string) => changes.apply(changeSetId, hash, windowA, signal),
    state: () => changes.state(server.id, windowA, signal),
  };
}

const handEdited = () => stampHeader(SITE, BODY, label).replace('listen 80', 'listen 8080');
const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('Keep live', () => {
  it('re-stamps a hand-edited file’s header, and changes nothing in its body', async () => {
    const t = setup();
    t.fake.files.set(SITE, handEdited());
    const changeSet = await t.plan({ area: 'keepLive', path: SITE });
    expect(ServerChangeSetSchema.parse(changeSet)).toEqual(changeSet);
    expect(changeSet).toMatchObject({
      serverName: 'web-1',
      riskClass: 'write',
      context: { tag: 'staging', name: 'web-1' },
      rung: { rung: 'confirm', source: 'default', team: null },
      warnings: [],
      serverReaches: [],
      expiresAt: '2026-10-24T09:15:00.000Z',
    });
    const [op] = changeSet.operations;
    if (op?.kind !== 'file') throw new Error('expected a file');
    expect(op).toMatchObject({ path: SITE, owner: 'root', group: 'root', mode: '0644', drift: 'handEdited' });
    expect(op.before).toBe(handEdited());
    const [before, ...beforeBody] = (op.before ?? '').split('\n');
    const [after, ...afterBody] = (op.after ?? '').split('\n');
    expect(afterBody).toEqual(beforeBody);
    expect(after).not.toBe(before);
    expect(stampHeader(SITE, afterBody.join('\n'), label).split('\n')[0]).toBe(after);
    expect(op.diff.split('\n').filter((line) => /^[-+][^-+]/.test(line))).toEqual([
      `-${before}`,
      `+${after}`,
    ]);
    const { changeSetId, hash, serverId, request, operations, riskClass, createdAt } = changeSet;
    expect(changeSetId).toMatch(/^cs_/);
    // Salted with a random value of its own (review of #293): never the bare hash of what it covers.
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(changeSetHash({ serverId, request, operations, riskClass, createdAt }, ''));
    expect(t.previews).toEqual([
      {
        applet: 'deploy',
        riskClass: 'write',
        target: 'web-1',
        payloadHash: hash,
        summary: 'keepLive apply · web-1 · 1 file, 0 commands',
      },
    ]);
  });

  it('refuses a file with no hand edit to keep, no header, or nothing there', async () => {
    const t = setup();
    t.fake.files.set(SITE, stampHeader(SITE, BODY, label));
    t.fake.files.set(CRON, BODY);
    for (const target of [SITE, CRON, HOOK, '/etc/cron.d/other-app'])
      expect(await rejection(t.plan({ area: 'keepLive', path: target }))).toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notManaged' },
      });
  });
});

describe('planning a change set', () => {
  it('refuses sudoRequired before it reads any file, and never asks for a password', async () => {
    const t = setup();
    t.fake.privilege = 'sudoPassword';
    const error = await rejection(t.plan({ area: 'keepLive', path: SITE }));
    expect(error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'sudoRequired' } });
    expect((error as { hint?: string }).hint).toContain('deploy ALL=(ALL) NOPASSWD: ALL');
    expect(t.fake.scripts.some((script) => script.startsWith(READ_HEADER))).toBe(false);
  });

  it('refuses a Server that isn’t Ubuntu 24.04 or Debian 12', async () => {
    const t = setup();
    t.fake.os = 'alpine 3.20';
    expect(await rejection(t.plan({ area: 'keepLive', path: SITE }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unsupportedOs' },
    });
    // The RHEL family (server observability, item 6): a server's upkeep plans there, and nothing else does.
    t.fake.os = 'rocky 9.4';
    expect(await rejection(t.plan({ area: 'keepLive', path: SITE }))).toMatchObject({
      data: { reason: 'unsupportedOs' },
    });
    const reboot = await t.plan({ area: 'reboot' }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(reboot).not.toMatchObject({ data: { reason: 'unsupportedOs' } });
  });

  it('says an area that has no module is unsupported', async () => {
    // Every area is built now: the engine without one still refuses it, never plans it.
    const t = setup({ areas: { keepLive: AREAS.keepLive } });
    expect(await rejection(t.plan({ area: 'firewall', action: 'enable' }))).toMatchObject({
      code: 'UNSUPPORTED',
    });
  });

  it('refuses a provisioning step: only deploy.provision.plan plans those (review of #315)', async () => {
    const t = setup();
    const refused = await rejection(t.plan({ area: 'provision', step: 'base' }));
    expect(refused).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'provisionOnly' } });
    expect(t.fake.scripts).toEqual([]);
  });

  // Deploy Phase 3 plan §3.6: the deploy user's record and the provisioning login's reach one machine.
  it('plans for an environment linked to another record of the same machine, never of another machine', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    const signal = new AbortController().signal;
    const site = {
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    } as const;
    // The environments are linked to the deploy user's record; changes go through root's, of the same machine.
    const admin = t.store.servers.insert({
      ...t.draft,
      name: 'web-1 (root)',
      user: 'root',
      host: 'WEB-1.example.com',
    });
    const planned = await t.changes.plan(admin.id, site, windowA, signal);
    expect(planned).toMatchObject({
      serverId: admin.id,
      context: { projectId: t.projectId, environmentKey: 'staging' },
    });
    expect(planned.warnings).not.toContain('appUserSudo'); // deploy owns the path; root changes the server
    const state = await t.changes.state(admin.id, windowA, signal);
    expect(state.environments.map((e) => e.environmentKey)).toEqual(['staging', 'production']);
    const hop = {
      alias: null,
      host: 'bastion-b.example.com',
      port: 22,
      user: 'ops',
      auth: 'agent' as const,
      keyFile: null,
    };
    for (const other of [
      { ...t.draft, name: 'web-1 via b', user: 'root', jumpHosts: [hop] },
      { ...t.draft, name: 'web-1 on 2222', user: 'root', port: 2222 },
    ]) {
      const elsewhere = t.store.servers.insert(other);
      expect(await rejection(t.changes.plan(elsewhere.id, site, windowA, signal)), other.name).toMatchObject({
        code: 'NOT_FOUND',
        data: { reason: 'notLinked' },
      });
    }
  });

  // Deploy Phase 3 plan §2 choice 5: the provisioner plans each change set over one session and one probe.
  it('plans over a session it is given as plan() does, and registers and keeps nothing', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    const site = {
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    } as const;
    const planned = await t.plan(site);
    const previews = t.previews.length;
    const session = fakeSession(t.fake);
    const probe = await probeServer(session);
    const scripts = t.fake.scripts.length;
    const server = t.store.servers.get(t.serverId)!;
    const { changeSet, home, privilege } = await t.changes.planWith(server, site, {
      session,
      probe,
      privilege: 'sudo',
    });
    const facts = (changes: typeof planned) => {
      const { hash, changeSetId, createdAt, expiresAt, ...rest } = changes;
      expect([hash, changeSetId, createdAt, expiresAt].every((value) => typeof value === 'string')).toBe(
        true,
      );
      return rest;
    };
    expect(facts(changeSet)).toEqual(facts(planned));
    expect([home, privilege]).toEqual([probe.home, 'sudo']);
    expect(t.previews).toHaveLength(previews);
    expect(t.fake.scripts.slice(scripts).some((s) => s.startsWith(PROBE_HEADER))).toBe(false); // no probe of its own
    expect(await rejection(t.apply(changeSet.changeSetId, changeSet.hash))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
    // A provisioning step plans only this way: plan() refuses it, planWith reaches the area.
    const base = await t.changes.planWith(
      server,
      { area: 'provision', step: 'base' },
      { session, probe, privilege: 'sudo' },
    );
    expect(base.changeSet.operations.map((op) => op.kind)).toEqual(['packages']);
    // Review of #318: the engine checks the release itself, whatever the caller did.
    for (const os of [null, { id: 'debian', version: '11', pretty: 'Debian 11' }]) {
      const refused = await rejection(
        t.changes.planWith(
          server,
          { area: 'provision', step: 'base' },
          {
            session,
            probe: { ...probe, os, supported: false },
            privilege: 'sudo',
          },
        ),
      );
      expect(refused).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedOs' } });
    }
  });

  it('starts a change set planned elsewhere through the same guard and job as apply', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    const session = fakeSession(t.fake);
    const probe = await probeServer(session);
    const planned = await t.changes.planWith(
      t.store.servers.get(t.serverId)!,
      { area: 'site', projectId: t.projectId, environmentKey: 'staging', action: 'apply' },
      { session, probe, privilege: 'sudo' },
    );
    expect(await t.changes.start(planned, windowA)).toEqual({ jobId: 'job_1' });
    expect(t.starts).toHaveLength(1);
    expect(t.starts[0]!.changeSet).toBe(planned.changeSet);
    expect(t.starts[0]!.home).toBe(probe.home);
    expect(t.approvals).toEqual([]); // the caller walked the approval
    const files = jobFiles(jobRunDir(probe.home, 'job_9'));
    expect(t.starts[0]!.build({ jobId: 'job_9', marker: 'a'.repeat(32), files }).steps).toContain('validate');
  });

  it('plans from what the caller read instead of the area’s own read, for a firewall not installed yet', async () => {
    const t = setup();
    const session = fakeSession(t.fake);
    const probe = {
      ...(await probeServer(session)),
      tools: { nginx: null, supervisor: null, certbot: null, ufw: null },
    };
    const scripts = t.fake.scripts.length;
    const rule = (port: number, comment: string): FirewallRule => ({
      action: 'allow',
      port,
      toPort: null,
      proto: 'tcp',
      from: 'any',
      comment,
    });
    const request: ServerChangeRequest = {
      area: 'firewall',
      action: 'apply',
      rules: [rule(22, 'ssh'), rule(80, 'http'), rule(443, 'https')],
      enable: true,
    };
    const { changeSet } = await t.changes.planWith(
      t.store.servers.get(t.serverId)!,
      request,
      { session, probe, privilege: 'sudo' },
      { inspected: emptyFirewallRead(parseSshConnection('192.168.4.7 51234 10.0.0.5 22')!) },
    );
    expect(t.fake.scripts.slice(scripts).some((s) => s.includes('ufw'))).toBe(false);
    const argv = changeSet.operations.map((op) => (op.kind === 'command' ? op.argv.join(' ') : op.kind));
    expect(argv.at(-1)).toBe('ufw --force enable');
    expect(argv.filter((line) => line.includes(' delete '))).toEqual([]);
  });

  it('refuses an environment the Server isn’t linked to', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    t.store.projectLinks.remove({
      projectId: t.projectId,
      environmentKey: 'production',
      applet: 'shared',
      kind: 'server',
      targetId: t.serverId,
    });
    expect(
      await rejection(
        t.plan({ area: 'site', projectId: t.projectId, environmentKey: 'production', action: 'apply' }),
      ),
    ).toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });
  });

  it('runs a Project area as the deploy path’s owner: never root, and warns when that user has sudo', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    const site = {
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    } as const;
    const first = await t.plan(site);
    expect(first.context).toEqual({ projectId: t.projectId, environmentKey: 'staging' });
    expect(first.warnings).toEqual(['dnsNotHere', 'appUserSudo']);
    expect(first.serverReaches).toEqual(['acme-v02.api.letsencrypt.org']);
    const [written] = first.operations;
    expect(written?.kind === 'file' && written.after).toContain('# as deploy\n');
    expect(t.fake.scripts.find((s) => s.startsWith(READ_HEADER))).toContain("owner '/var/www/shop'");

    t.fake.owners.set('/var/www/shop', 'www-data');
    expect((await t.plan(site)).warnings).toEqual(['dnsNotHere']);

    t.fake.owners.set('/var/www/shop', 'root');
    expect(await rejection(t.plan(site))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'appUserRoot' },
    });

    t.fake.owners.set('/var/www/shop', 'Bad Name');
    expect(await rejection(t.plan(site))).toMatchObject({
      data: { reason: 'unsafeValue', field: 'appUser' },
    });

    t.fake.owners.delete('/var/www/shop');
    expect(await rejection(t.plan(site))).toMatchObject({ code: 'TOOL_FAILED' });
  });

  it('gives the area the app user’s home and primary group, as the Server reports them (review of #292)', async () => {
    const seen: Array<[string | null | undefined, string | null | undefined]> = [];
    const recording: typeof siteArea = {
      ...siteArea,
      plan: (input) => {
        seen.push([input.appHome, input.appGroup]);
        return siteArea.plan(input);
      },
    };
    const t = setup({ areas: { ...AREAS, site: recording } });
    await t.plan({ area: 'site', projectId: t.projectId, environmentKey: 'staging', action: 'apply' });
    expect(seen).toEqual([['/home/deploy', 'deploy']]);
    const script = t.fake.scripts.find((s) => s.startsWith(READ_HEADER)) ?? '';
    expect(script).toContain('getent passwd -- "$u"');
    expect(script).toContain('id -gn -- "$u"');
  });

  it('warns appUserSudo when the deploy path’s owner has passwordless sudo, even over root', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    const site = {
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    } as const;
    t.fake.privilege = 'root';
    t.fake.owners.set('/var/www/shop', 'ubuntu');
    t.fake.passwordless.add('/var/www/shop');
    expect((await t.plan(site)).warnings).toEqual(['dnsNotHere', 'appUserSudo']);
    expect(t.fake.scripts.find((s) => s.startsWith(READ_HEADER))).toContain('sudo -n -l -U');
    t.fake.passwordless.clear();
    expect((await t.plan(site)).warnings).toEqual(['dnsNotHere']);
  });

  it('shows each file as the Server has it, warns before replacing a hand edit or a foreign file', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    t.fake.owners.set('/var/www/shop', 'www-data');
    t.fake.files.set(SITE, handEdited());
    t.fake.files.set(CRON, 'someone else’s\n');
    const changeSet = await t.plan({
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    });
    expect(changeSet.warnings).toEqual(['handEditedOverwritten', 'foreignFile', 'dnsNotHere']);
    const files = changeSet.operations.flatMap((op) => (op.kind === 'file' ? [op] : []));
    expect(files.map((f) => [f.path, f.drift, f.before !== null, f.after !== null])).toEqual([
      [SITE, 'handEdited', true, true],
      [CRON, 'foreign', true, false],
    ]);
    expect(files[1]?.diff).toBe(`--- ${CRON}\n+++ /dev/null\n@@ -1 +0,0 @@\n-someone else’s`);
    const commands = changeSet.operations.flatMap((op) => (op.kind === 'command' ? [op] : []));
    expect(commands.every((op) => op.sudo)).toBe(true);
  });

  it('leaves out a file already as rendered, and never writes over a link or a file it can’t show', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    t.fake.owners.set('/var/www/shop', 'www-data');
    t.fake.files.set(SITE, stampHeader(SITE, `# as www-data\n${BODY}`, label));
    const same = await t.plan({
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    });
    expect(same.operations.some((op) => op.kind === 'file')).toBe(false);
    t.fake.links.add(SITE);
    expect(
      await rejection(
        t.plan({ area: 'site', projectId: t.projectId, environmentKey: 'staging', action: 'apply' }),
      ),
    ).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } });
  });

  it('masks secret-named settings in what it shows, and applies the file as it is', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    t.fake.owners.set('/var/www/shop', 'www-data');
    t.fake.files.set(SITE, stampHeader(SITE, 'env[DB_PASSWORD] = hunter22\n', label));
    const shown = await t.plan({
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    });
    const [file] = shown.operations;
    expect(file?.kind === 'file' && [file.before, file.diff].join('\n')).not.toContain('hunter22');
    expect(file?.kind === 'file' && file.before).toContain('env[DB_PASSWORD] = [redacted]');
    await t.apply(shown.changeSetId, shown.hash);
    const [kept] = t.starts[0]?.changeSet.operations ?? [];
    expect(kept?.kind === 'file' && kept.before).toContain('hunter22');
  });

  it('runs commands without sudo when the SSH user is root', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    t.fake.privilege = 'root';
    const changeSet = await t.plan({
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'apply',
    });
    expect(changeSet.operations.flatMap((op) => (op.kind === 'command' ? [op.sudo] : []))).toEqual([
      false,
      false,
      false,
    ]);
    expect(changeSet.warnings).not.toContain('appUserSudo');
  });

  it('asks at the change set’s class’s rung for the Server’s own tag, or the Project environment’s', async () => {
    const riskClass = { value: 'write' as RiskClass };
    const expected: Record<EnvironmentTag, Partial<Record<RiskClass, string>>> = {
      development: { write: 'allow', destructive: 'confirm', execute: 'allow', provision: 'confirm' },
      staging: { write: 'confirm', destructive: 'typed', execute: 'confirm', provision: 'confirm' },
      production: { write: 'preview', destructive: 'typed', execute: 'confirm', provision: 'typed' },
      local: {},
      testing: {},
    };
    for (const tag of ['development', 'staging', 'production'] as const) {
      const t = setup({ areas: { ...AREAS, service: serviceArea(riskClass), site: siteArea }, tag });
      for (const value of ['write', 'destructive', 'execute', 'provision'] as const) {
        riskClass.value = value;
        const changeSet = await t.plan({ area: 'service', service: 'redis', action: 'restart' });
        expect([tag, value, changeSet.rung.rung]).toEqual([tag, value, expected[tag][value]]);
        expect(changeSet.context).toEqual({ tag, name: 'web-1' });
      }
    }
    // A Project area asks at its environment's rung, whatever the Server's own tag.
    const t = setup({ areas: { ...AREAS, site: siteArea }, tag: 'development' });
    t.fake.owners.set('/var/www/shop-prod', 'www-data');
    const production = await t.plan({
      area: 'site',
      projectId: t.projectId,
      environmentKey: 'production',
      action: 'apply',
    });
    expect(production.rung.rung).toBe('preview');
  });

  // Review of #318: a second record of the same machine, tagged more lightly, can't lower a Server change's rung.
  it('asks at the strictest tag among the saved records of the same machine', async () => {
    const riskClass = { value: 'provision' as RiskClass };
    const t = setup({ areas: { ...AREAS, service: serviceArea(riskClass) }, tag: 'development' });
    const restart = { area: 'service', service: 'redis', action: 'restart' } as const;
    expect((await t.plan(restart)).rung.rung).toBe('confirm');
    t.store.servers.insert({ ...t.draft, name: 'web-1 (deploy)', user: 'app', environment: 'production' });
    t.store.servers.insert({ ...t.draft, name: 'web-2', host: 'web-2.example.com', environment: 'local' });
    const planned = await t.plan(restart);
    expect(planned.rung.rung).toBe('typed');
    expect(planned.context).toEqual({ tag: 'production', name: 'web-1' });
    // The production record plans at its own tag: the development one doesn't lower it.
    const production = t.store.servers.list().find((s) => s.name === 'web-1 (deploy)')!;
    const signal = new AbortController().signal;
    const theirs = await t.changes.plan(production.id, restart, windowA, signal);
    expect([theirs.rung.rung, theirs.context]).toEqual([
      'typed',
      { tag: 'production', name: 'web-1 (deploy)' },
    ]);
  });
});

describe('a server’s upkeep through the engine (monitor applet design §4.9)', () => {
  /** A stand-in for the updates area: what inspect was asked, and the detail and serves the area saw. */
  function upkeepArea() {
    const seen: { request?: unknown; serves?: unknown } = {};
    const area: AreaModule<Extract<ServerChangeRequest, { area: 'updates' }>, string> = {
      reads: () => ({ paths: [], appUser: false, serves: true }),
      inspect: ({ request }) => {
        seen.request = request;
        return Promise.resolve('read');
      },
      plan: ({ serves, inspected }) => {
        seen.serves = serves;
        return {
          riskClass: 'provision',
          operations: [{ kind: 'command', argv: ['systemctl', 'restart', 'cron.service'], why: 'restart' }],
          detail: { area: 'restart', units: [String(inspected)] },
        };
      },
    };
    return { area, seen };
  }
  const security = { area: 'updates', packages: 'security' } as const;

  it('hands inspect the request, and gives back what the area adds for the monitor applet', async () => {
    const { area, seen } = upkeepArea();
    const t = setup({ areas: { updates: area }, tag: 'development' });
    const signal = new AbortController().signal;
    const { changeSet, detail } = await t.changes.planDetailed(t.serverId, security, windowA, signal);
    expect(seen.request).toEqual(security);
    expect(detail).toEqual({ area: 'restart', units: ['read'] });
    expect(changeSet.request).toEqual(security);
    // plan() is the same change set without it, and both register their preview with the job's action.
    expect(await t.plan(security)).not.toHaveProperty('detail');
    expect(t.previews.map((preview) => preview.summary)).toEqual([
      'updates install · web-1 · 0 files, 1 command',
      'updates install · web-1 · 0 files, 1 command',
    ]);
  });

  it('names the environments the machine serves and their other Servers, never a record of the same machine', async () => {
    const { area, seen } = upkeepArea();
    const t = setup({ areas: { updates: area } });
    const web2 = t.store.servers.insert({ ...t.draft, name: 'web-2', host: 'web-2.example.com' });
    const alias = t.store.servers.insert({ ...t.draft, name: 'web-1 (app)', user: 'app' });
    for (const targetId of [web2.id, alias.id])
      t.store.projectLinks.add({
        projectId: t.projectId,
        environmentKey: 'production',
        applet: 'shared',
        kind: 'server',
        targetId,
      });
    await t.plan(security);
    expect(seen.serves).toEqual({
      environments: [
        { projectId: t.projectId, environmentKey: 'staging' },
        { projectId: t.projectId, environmentKey: 'production' },
      ],
      siblings: [{ serverId: web2.id, name: 'web-2' }],
    });
  });

  it('asks at the strictest rung among the Server’s tags and the environments it serves, so team floors apply', async () => {
    const { area } = upkeepArea();
    const t = setup({ areas: { updates: area }, tag: 'development' });
    const planned = await t.plan(security);
    // development's provision rung is confirm; the production environment it serves asks typed.
    expect([planned.rung.rung, planned.context]).toEqual([
      'typed',
      { projectId: t.projectId, environmentKey: 'production' },
    ]);
  });
});

describe('applying a change set', () => {
  it('applies only the hash shown, at the change set’s rung, then starts its job', async () => {
    const t = setup();
    t.fake.files.set(SITE, handEdited());
    const changeSet = await t.plan({ area: 'keepLive', path: SITE });
    expect(await rejection(t.apply(changeSet.changeSetId, 'e'.repeat(64)))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch', riskClass: 'write', target: 'web-1' },
    });
    expect(await t.apply(changeSet.changeSetId, changeSet.hash)).toEqual({ jobId: 'job_1' });
    expect(t.approvals).toEqual([
      expect.objectContaining({
        applet: 'deploy',
        riskClass: 'write',
        target: 'web-1',
        context: { tag: 'staging', name: 'web-1' },
        previewHash: changeSet.hash,
        atLeast: 'confirm',
      }),
    ]);
    expect(t.approvals[0]?.link).toContain('deploy/openServer?');
    const [start] = t.starts;
    expect(start?.changeSet).toEqual(changeSet);
    expect(start?.home).toBe('/home/deploy');
    const built = start?.build({
      jobId: 'job_1',
      marker: 'a'.repeat(32),
      files: jobFiles(jobRunDir('/home/deploy', 'job_1')),
    });
    expect(built?.steps).toEqual(['lock', 'verify', 'files', 'unlock']);
    expect(built?.text).toContain(`JOB_LOCK='/run/lock/${exe}-server'`);
    expect(built?.text).toContain('JOB_SUDO=true');
    // Each change set applies once.
    expect(await rejection(t.apply(changeSet.changeSetId, changeSet.hash))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
  });

  it('refuses to apply when the Server’s host, port, user or tag changed since the plan', async () => {
    const changes = [
      { host: 'web-2.example.com' },
      { port: 2222 },
      { user: 'ops' },
      { environment: 'production' as const },
    ];
    for (const change of changes) {
      const t = setup();
      t.fake.files.set(SITE, handEdited());
      const changeSet = await t.plan({ area: 'keepLive', path: SITE });
      t.store.servers.update(t.serverId, { ...t.draft, ...change });
      expect(
        await rejection(t.apply(changeSet.changeSetId, changeSet.hash)),
        JSON.stringify(change),
      ).toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'mismatch' },
      });
      expect(t.approvals).toEqual([]);
    }
  });

  it('keeps the change set, and registers its preview again, when the approval is declined', async () => {
    const t = setup();
    t.fake.files.set(SITE, handEdited());
    const changeSet = await t.plan({ area: 'keepLive', path: SITE });
    t.approve.decline = true;
    expect(await rejection(t.apply(changeSet.changeSetId, changeSet.hash))).toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    expect(t.previews).toHaveLength(2);
    t.approve.decline = false;
    expect(await t.apply(changeSet.changeSetId, changeSet.hash)).toEqual({ jobId: 'job_1' });
  });

  it('refuses an expired or discarded change set', async () => {
    const t = setup();
    t.fake.files.set(SITE, handEdited());
    const first = await t.plan({ area: 'keepLive', path: SITE });
    t.advance(15 * 60 * 1000 + 1);
    expect(await rejection(t.apply(first.changeSetId, first.hash))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'expired' },
    });
    const second = await t.plan({ area: 'keepLive', path: SITE });
    t.changes.discard(second.changeSetId);
    expect(await rejection(t.apply(second.changeSetId, second.hash))).toMatchObject({
      data: { reason: 'missing' },
    });
    expect(t.starts).toEqual([]);
  });
});

describe('a heartbeat’s URL through the engine (deploy Phase 4 plan §3.5, review focus 5)', () => {
  const PING = 'https://ping.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';
  const SECRET_PART = '5b2f8c1e';
  const INSTALL: Extract<ServerChangeRequest, { area: 'heartbeat' }> = {
    area: 'heartbeat',
    action: 'install',
    slug: 'app',
    every: 5,
  };
  const CONF = `/etc/${exe}/heartbeat-app.conf`;
  const built = (start: JobStart | undefined) =>
    start?.build({
      jobId: 'job_1',
      marker: 'a'.repeat(32),
      files: jobFiles(jobRunDir('/home/deploy', 'job_1')),
    });

  it('binds the URL by a salted digest: no change set, preview or approval holds it, and a new one is a mismatch', async () => {
    const t = setup();
    t.urls.set('heartbeat:app', PING);
    const changeSet = await t.plan(INSTALL);
    expect(changeSet.serverReaches).toEqual(['ping.example.com:443']);
    expect(JSON.stringify(changeSet)).not.toContain(SECRET_PART);
    expect(JSON.stringify(t.previews)).not.toContain(SECRET_PART);
    expect(t.fake.scripts.join('\n')).not.toContain(SECRET_PART);
    // deploy.heartbeats.setUrl after the plan: the change set no longer writes the URL the user saw it with.
    t.urls.set('heartbeat:app', `${PING}-new`);
    expect(await rejection(t.apply(changeSet.changeSetId, changeSet.hash))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    t.urls.delete('heartbeat:app');
    expect(await rejection(t.apply(changeSet.changeSetId, changeSet.hash))).toMatchObject({
      data: { reason: 'mismatch' },
    });
    expect(t.approvals).toEqual([]);
    expect(t.fake.writes).toEqual([]);
    expect(t.starts).toEqual([]);
  });

  it('hashes the digest with the rest: the same change set with another URL has another hash', () => {
    const facts = {
      serverId: 's1',
      request: INSTALL,
      operations: [],
      riskClass: 'write' as const,
      createdAt: '2026-10-28T09:00:00.000Z',
    };
    const salt = 'f'.repeat(64);
    expect(changeSetHash({ ...facts, secrets: 'a'.repeat(64) }, salt)).not.toBe(
      changeSetHash({ ...facts, secrets: 'b'.repeat(64) }, salt),
    );
    // A change set without secrets hashes as it always has.
    expect(changeSetHash({ ...facts, secrets: undefined }, salt)).toBe(changeSetHash(facts, salt));
  });

  it('writes its file over stdin once approved, before the job starts, and hands the job what it wrote', async () => {
    const t = setup();
    t.urls.set('heartbeat:app', PING);
    const changeSet = await t.plan(INSTALL);
    expect(await t.apply(changeSet.changeSetId, changeSet.hash)).toEqual({ jobId: 'job_1' });
    expect(t.approvals).toHaveLength(1);
    expect(JSON.stringify(t.approvals)).not.toContain(SECRET_PART);
    expect(t.fake.writes).toHaveLength(1);
    const [written] = t.fake.writes;
    expect(written?.input).toBe(`url = "${PING}"\n`);
    expect(written?.script).not.toContain(SECRET_PART);
    expect(written?.script).toContain(CONF);
    const job = built(t.starts[0]);
    expect(job?.text).not.toContain(SECRET_PART);
    expect(job?.text).toContain(`JOB_SECRETS=('${CONF}')`);
    expect(job?.text).toContain("JOB_SECRETS_NEW=('1')");
    expect(job?.steps).toEqual(['lock', 'verify', 'files', 'reload', 'commands', 'unlock']);
  });

  it('Replace: a new URL for the same units changes only its file', async () => {
    const t = setup();
    t.urls.set('heartbeat:app', PING);
    // The units as the first install wrote them (a window sees LoadCredential= masked, as a job record does).
    const installed = heartbeat.plan({
      request: INSTALL,
      server: t.store.servers.get(t.serverId)!,
      probe: {} as ServerProbe,
      privilege: 'sudo',
      environment: null,
      appUser: null,
      live: new Map(),
      secrets: new Map([['heartbeat:app', PING]]),
    });
    for (const op of installed.operations)
      if (op.kind === 'file' && op.body !== null)
        t.fake.files.set(op.path, stampHeader(op.path, op.body, null));
    t.urls.set('heartbeat:app', 'https://ping.example.com/replaced');
    t.fake.writeExit = 0;
    const replaced = await t.plan(INSTALL);
    expect(replaced.operations.map((op) => op.kind)).toEqual(['command', 'command', 'command']);
    await t.apply(replaced.changeSetId, replaced.hash);
    expect(t.fake.writes.map((write) => write.input)).toEqual([
      'url = "https://ping.example.com/replaced"\n',
    ]);
    expect(built(t.starts[0])?.text).toContain("JOB_SECRETS_NEW=('0')");
  });

  it('removes the files it made when the job doesn’t start, and keeps one it replaced (security review of #416)', async () => {
    const t = setup();
    t.urls.set('heartbeat:app', PING);
    t.jobStart.fail = true;
    const made = await t.plan(INSTALL);
    expect(await rejection(t.apply(made.changeSetId, made.hash))).toMatchObject({ code: 'TOOL_FAILED' });
    const removals = t.fake.scripts.filter((script) => script.startsWith(SECRET_REMOVE_HEADER));
    expect(removals).toHaveLength(1);
    expect(removals[0]).toContain(`'rm' '-f' '--' '${CONF}'`);
    expect(removals[0]).not.toContain(SECRET_PART);
    // A Replace: the file was there, and keeps the URL the user approved.
    t.fake.writeExit = 0;
    const replaced = await t.plan(INSTALL);
    expect(await rejection(t.apply(replaced.changeSetId, replaced.hash))).toMatchObject({
      code: 'TOOL_FAILED',
    });
    expect(t.fake.scripts.filter((script) => script.startsWith(SECRET_REMOVE_HEADER))).toHaveLength(1);
  });

  it('keeps the digest of the URL a succeeded job wrote: a test ping names the host only while it’s the one applied', async () => {
    // Review of #416: an abandoned Replace leaves the core holding a URL the Server doesn't ping.
    const t = setup();
    t.urls.set('heartbeat:app', PING);
    const installed = await t.plan(INSTALL);
    expect(t.previews.at(-1)?.summary).toBe(
      'heartbeat install · web-1 · pings ping.example.com:443 · 2 files, 2 commands',
    );
    await t.apply(installed.changeSetId, installed.hash);
    expect(t.urls.has('heartbeat-applied:app')).toBe(false);
    t.starts[0]?.succeeded?.();
    await vi.waitFor(() => expect(t.urls.has('heartbeat-applied:app')).toBe(true));
    expect(t.urls.get('heartbeat-applied:app')).not.toContain(SECRET_PART);

    const SERVICE = `/etc/systemd/system/${exe}-heartbeat-app.service`;
    t.fake.files.set(SERVICE, stampHeader(SERVICE, '[Service]\n', null));
    const START = { area: 'heartbeat', action: 'start', slug: 'app' } as const;
    expect((await t.plan(START)).serverReaches).toEqual(['ping.example.com:443']);
    expect(t.previews.at(-1)?.summary).toBe(
      'heartbeat start · web-1 · pings ping.example.com:443 · 0 files, 1 command',
    );
    // Replace sent a new URL, and its install was never applied: the Server still pings the old one.
    t.urls.set('heartbeat:app', 'https://other.example.com/x');
    expect((await t.plan(START)).serverReaches).toEqual([]);
    expect(t.previews.at(-1)?.summary).toBe('heartbeat start · web-1 · 0 files, 1 command');

    const removed = await t.plan({ area: 'heartbeat', action: 'remove', slug: 'app' });
    await t.apply(removed.changeSetId, removed.hash);
    expect(t.urls.has('heartbeat-applied:app')).toBe(true);
    t.starts[1]?.succeeded?.();
    await vi.waitFor(() => expect(t.urls.has('heartbeat-applied:app')).toBe(false));
  });

  it('starts no job when its file can’t be written: a link, or a file that isn’t root’s alone', async () => {
    const t = setup();
    t.urls.set('heartbeat:app', PING);
    t.fake.writeExit = 3;
    const changeSet = await t.plan(INSTALL);
    const error = await rejection(t.apply(changeSet.changeSetId, changeSet.hash));
    expect(error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } });
    expect(JSON.stringify(error)).not.toContain(SECRET_PART);
    t.fake.writeExit = 1;
    const again = await t.plan(INSTALL);
    expect(await rejection(t.apply(again.changeSetId, again.hash))).toMatchObject({ code: 'TOOL_FAILED' });
    expect(t.starts).toEqual([]);
  });
});

describe('what TLS reads (PR 11)', () => {
  it('passes certbot’s certificates and the domains’ addresses to the area, and the Server page lists them', async () => {
    const seen: { input?: AreaInput<Extract<ServerChangeRequest, { area: 'tls' }>> } = {};
    const tlsArea: AreaModule<Extract<ServerChangeRequest, { area: 'tls' }>> = {
      reads: () => ({ paths: [], appUser: false, certificates: true, resolve: ['shop.example.com'] }),
      plan: (input) => {
        seen.input = input;
        return {
          riskClass: 'write',
          operations: [
            {
              kind: 'command',
              argv: ['certbot', 'certonly', '--email', input.request.email ?? ''],
              why: 'issue',
            },
          ],
        };
      },
    };
    const t = setup({ areas: { ...AREAS, tls: tlsArea } });
    t.fake.certificates.push({
      name: `${exe}-var-www-shop`,
      domains: ['shop.example.com'],
      expiry: '2027-01-22 09:00:00+00:00 (VALID: 89 days)',
    });
    t.fake.addresses.push('203.0.113.7', '2001:db8::7');
    t.fake.dns.set('shop.example.com', ['203.0.113.7']);
    const shown = await t.plan({
      area: 'tls',
      projectId: t.projectId,
      environmentKey: 'staging',
      action: 'issue',
      email: 'ops@example.com',
    });
    const listed = [
      { name: `${exe}-var-www-shop`, domains: ['shop.example.com'], expiresAt: '2027-01-22T09:00:00.000Z' },
    ];
    expect(seen.input?.certificates).toEqual(listed);
    expect(seen.input?.dns).toEqual({
      addresses: ['203.0.113.7', '2001:db8::7'],
      resolved: new Map([['shop.example.com', ['203.0.113.7']]]),
    });
    // What the window sees has no email; the job applies the change set as hashed.
    expect(JSON.stringify(shown)).not.toContain('ops@example.com');
    await t.apply(shown.changeSetId, shown.hash);
    expect(JSON.stringify(t.starts[0]?.changeSet.operations)).toContain('ops@example.com');
    expect((await t.state()).certificates).toEqual(listed);
  });
});

describe('the Server page’s managed state', () => {
  it('lists each managed file with its drift, and what a linked environment expects', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    t.fake.owners.set('/var/www/shop', 'www-data');
    const pool = `/etc/php/8.3/fpm/pool.d/${managedName('/var/www/shop')}.conf`;
    const workers = `/etc/supervisor/conf.d/${managedName('/var/www/other')}-queue.conf`;
    t.fake.files.set(SITE, stampHeader(SITE, `# as www-data\n${BODY}`, label)); // as rendered
    t.fake.files.set(pool, stampHeader(pool, '[shop]\n', label).replace('[shop]', '[edited]'));
    t.fake.files.set(workers, '[program:x]\n'); // no header
    t.fake.files.set(HOOK, stampHeader(HOOK, 'systemctl reload nginx\n', null));
    t.fake.files.set('/etc/nginx/sites-available/default', 'server {}\n'); // not {brand}'s
    const state = await t.state();
    expect(ServerManagedStateSchema.parse(state)).toEqual(state);
    // Production's deploy path isn't on the Server yet, so nothing says what it expects.
    expect(state.files).toEqual([
      { path: CRON, area: 'cron', drift: 'missing', projectLabel: 'Shop', environmentKey: 'staging' },
      { path: HOOK, area: 'tls', drift: 'none', projectLabel: null, environmentKey: null },
      { path: SITE, area: 'site', drift: 'none', projectLabel: 'Shop', environmentKey: 'staging' },
      { path: pool, area: 'site', drift: 'handEdited', projectLabel: 'Shop', environmentKey: 'staging' },
      { path: workers, area: 'workers', drift: 'foreign', projectLabel: null, environmentKey: null },
    ]);
    expect(state.environments).toEqual([
      { projectId: t.projectId, environmentKey: 'staging', projectName: 'Shop' },
      { projectId: t.projectId, environmentKey: 'production', projectName: 'Shop' },
    ]);
    // certbot lists none on this Server (PR 11).
    expect(state).toMatchObject({ sites: [], workers: [], cron: [], firewall: null, certificates: [] });
  });

  it('shows a file the project file now renders differently as outOfDate', async () => {
    const t = setup({ areas: { ...AREAS, site: siteArea } });
    t.fake.owners.set('/var/www/shop', 'www-data');
    t.fake.files.set(SITE, stampHeader(SITE, BODY, label));
    const state = await t.state();
    expect(state.files.find((f) => f.path === SITE)?.drift).toBe('outOfDate');
  });

  it('reads without sudo for a user who has none, and needs no Project', async () => {
    const t = setup();
    t.fake.privilege = 'sudoPassword';
    t.fake.files.set(SITE, handEdited());
    const state = await t.state();
    expect(state.files.map((f) => f.drift)).toEqual(['handEdited']);
    expect(t.fake.scripts.find((s) => s.startsWith(READ_HEADER))).toContain('r() { "$@"; }');
  });
});
