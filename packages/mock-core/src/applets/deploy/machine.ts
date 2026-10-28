import {
  suiteError,
  type BackupEngine,
  type DeployEnvironmentSettings,
  type ManagedDrift,
  type ManagedFile,
  type ManagedFileArea,
  type ManagedSite,
  type ManagedWorker,
  type Server,
  type ServerCertificate,
  type ServerFirewall,
  type ServerManagedState,
  type ServerPhp,
  type ServerPrivilege,
  type ServerProbe,
  type ServerService,
  type ServerServiceId,
} from '@suite/contracts';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/fixtures/projects';
import { projectRecord, projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { readRecipe } from './recipe';
import { deployStore } from './store';
import {
  commentOf,
  cronPath,
  headerLine,
  managedName,
  RENEWAL_HOOK,
  renderCron,
  renderSite,
  renderWorkers,
  renewalHook,
  type Rendered,
} from './templates';

// What a fake Server holds for the Server page (deploy Phase 2 plan §3.2–§3.5): its probe, the files {applet.deploy}
// manages with the body each header records, the sites, workers, cron, firewall and certificates, and what each Project
// environment linked to it would render, which gives `outOfDate` and `missing`. The deploy scenario seeds shop-staging
// with a hand-edited nginx file and an out-of-date worker, and makes shop-prod's sudo ask for a password.

/** A managed file: the live body, and the body its header records (null: no header, someone else wrote it). */
export interface FakeFile {
  body: string;
  recorded: string | null;
  area: ManagedFileArea;
  owner: { projectId: string; environmentKey: string; projectName: string } | null;
}

export interface FakeMachine {
  privilege: ServerPrivilege;
  home: string;
  /** The owner of every deploy path: the app's user. */
  appUser: string;
  php: ServerPhp[];
  services: ServerService[];
  files: Map<string, FakeFile>;
  sites: Map<string, ManagedSite>;
  workers: ManagedWorker[];
  firewall: ServerFirewall;
  certificates: ServerCertificate[];
  /** The client address and port `$SSH_CONNECTION` reports: what the firewall guard keeps reachable. */
  client: { address: string; port: number };
  /**
   * What the backup checks read as root (deploy Phase 4 plan §3.4): the engines without their dump tool, those whose
   * admin login needs a password, and the folders a backup uses that aren't root's alone.
   */
  backupHost: { noDumpTool: Set<BackupEngine>; passwordLogin: Set<BackupEngine>; unsafeFolders: Set<string> };
}

/** Every fake Server's disk, as its probe reports it (and the backup area's free-disk warning reads it). */
export const FAKE_DISK = { totalKb: 80_000_000, freeKb: 51_200_000 } as const;

export const SERVICE_VERSIONS: Readonly<Record<ServerServiceId, string>> = {
  mysql: '8.0.39',
  mariadb: '10.11.8',
  postgresql: '16.4',
  redis: '7.0.15',
};

function freshMachine(server: Server): FakeMachine {
  return {
    privilege: server.user === 'root' ? 'root' : 'sudo',
    home: server.user === 'root' ? '/root' : `/home/${server.user}`,
    appUser: server.user === 'root' ? 'www-data' : server.user,
    php: [{ version: '8.3', fpm: 'active', cliDefault: true }],
    services: [],
    files: new Map(),
    sites: new Map(),
    workers: [],
    firewall: {
      active: true,
      defaultIncoming: 'deny',
      rules: [{ action: 'allow', port: 22, toPort: null, proto: 'tcp', from: 'any', comment: 'ssh' }],
    },
    certificates: [],
    client: { address: '203.0.113.7', port: 22 },
    backupHost: { noDumpTool: new Set(), passwordLogin: new Set(), unsafeFolders: new Set() },
  };
}

/** The Server, or NOT_FOUND. */
export function serverRecord(mock: MockState, serverId: string): Server {
  const server = mock.savedServers.get(serverId);
  if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
  return server;
}

/** The fake Server's machine: a fresh Ubuntu with nothing managed until the scenario or a change set adds some. */
export function machineOf(mock: MockState, serverId: string): FakeMachine {
  const server = serverRecord(mock, serverId);
  const { machines } = deployStore(mock);
  let machine = machines.get(serverId);
  if (!machine) {
    machine = freshMachine(server);
    machines.set(serverId, machine);
  }
  return machine;
}

export interface LinkedEnvironment {
  projectId: string;
  environmentKey: string;
  projectName: string;
  settings: DeployEnvironmentSettings | null;
  /** The recipe's PHP version, for a site without its own. */
  php: string | null;
}

/** This machine's Project environments linked to the Server, with their project-file settings. */
export function linkedEnvironments(mock: MockState, serverId: string): LinkedEnvironment[] {
  return mock.projectLinks.flatMap((link) => {
    if (link.applet !== 'shared' || link.kind !== 'server' || link.targetId !== serverId) return [];
    if (!mock.projectRecords.has(link.projectId)) return [];
    const project = projectView(mock, projectRecord(mock, link.projectId));
    const read = readRecipe(mock, project);
    const settings = read.state === 'ok' ? (read.section.environments[link.environmentKey] ?? null) : null;
    return [
      {
        projectId: project.id,
        environmentKey: link.environmentKey,
        projectName: project.fileName ?? project.name,
        settings,
        php: read.state === 'ok' ? (read.section.recipe.php ?? null) : null,
      },
    ];
  });
}

export const sitePhp = (env: Pick<LinkedEnvironment, 'settings' | 'php'>): string =>
  env.settings?.site?.php ?? env.php ?? '8.3';

const hasCertificate = (machine: FakeMachine, path: string): boolean =>
  machine.certificates.some((c) => c.name === managedName(path));

/** Every file the environment's project file renders on this machine. */
export function environmentFiles(machine: FakeMachine, env: LinkedEnvironment, tls?: boolean): Rendered[] {
  const { settings } = env;
  if (settings === null) return [];
  const site = settings.site;
  const withTls = tls ?? (site?.tls === 'letsencrypt' && hasCertificate(machine, settings.path));
  return [
    ...(site ? renderSite(settings.path, site, sitePhp(env), machine.appUser, withTls) : []),
    ...renderWorkers(settings.path, settings, machine.appUser),
    ...renderCron(settings.path, settings, machine.appUser),
  ];
}

/** What every linked environment renders, and the renewal hook once a certificate exists. */
function desiredFiles(
  mock: MockState,
  serverId: string,
  machine: FakeMachine,
): Map<string, Rendered & { env: LinkedEnvironment | null }> {
  const desired = new Map<string, Rendered & { env: LinkedEnvironment | null }>();
  for (const env of linkedEnvironments(mock, serverId))
    for (const file of environmentFiles(machine, env)) desired.set(file.path, { ...file, env });
  if (machine.certificates.length > 0) desired.set(RENEWAL_HOOK, { ...renewalHook(), env: null });
  return desired;
}

export function driftOf(file: FakeFile, desired: Rendered | undefined): ManagedDrift {
  if (file.recorded === null) return 'foreign';
  if (file.recorded !== file.body) return 'handEdited';
  return desired !== undefined && desired.body !== file.body ? 'outOfDate' : 'none';
}

/** The file's whole text: its header line and its body. */
export async function fullText(
  path: string,
  file: Pick<FakeFile, 'body' | 'recorded' | 'owner'>,
  hash: (text: string) => Promise<string>,
): Promise<string> {
  if (file.recorded === null) return file.body;
  const header = headerLine(
    commentOf(path),
    await hash(file.recorded),
    file.owner?.projectName ?? '-',
    file.owner?.environmentKey ?? '-',
  );
  return `${header}\n${file.body}`;
}

// ── The reads ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** deploy.servers.probe. */
export function probe(mock: MockState, serverId: string): ServerProbe {
  const machine = machineOf(mock, serverId);
  const sudo = machine.privilege === 'root' || machine.privilege === 'sudo';
  // A Server the scenario seeds for provisioning says its own release (deploy Phase 3 plan §5.4).
  const os = deployStore(mock).hosts.get(serverId)?.os ?? {
    id: 'ubuntu',
    version: '24.04',
    pretty: 'Ubuntu 24.04.1 LTS',
  };
  return {
    os: structuredClone(os),
    supported:
      (os.id === 'ubuntu' && ['24.04', '26.04'].includes(os.version)) ||
      (os.id === 'debian' && os.version === '12'),
    uptimeSeconds: 1_209_600,
    load: [0.08, 0.12, 0.1],
    memory: { totalKb: 4_015_000, availableKb: 2_480_000 },
    disk: { ...FAKE_DISK },
    privilege: machine.privilege,
    home: machine.home,
    php: structuredClone(machine.php),
    services: structuredClone(machine.services),
    tools: { nginx: '1.24.0', supervisor: '4.2.5', certbot: sudo ? '2.9.0' : null, ufw: '0.36.2' },
    probedAt: mock.iso(),
  };
}

/** deploy.servers.state: every managed file with its drift, and what the Server holds. */
export function managedState(mock: MockState, serverId: string): ServerManagedState {
  const machine = machineOf(mock, serverId);
  const desired = desiredFiles(mock, serverId, machine);
  const files: ManagedFile[] = [...machine.files].map(([path, file]) => ({
    path,
    area: file.area,
    drift: driftOf(file, desired.get(path)),
    projectLabel: file.owner?.projectName ?? null,
    environmentKey: file.owner?.environmentKey ?? null,
  }));
  for (const [path, file] of desired)
    if (!machine.files.has(path))
      files.push({
        path,
        area: file.area,
        drift: 'missing',
        projectLabel: file.env?.projectName ?? null,
        environmentKey: file.env?.environmentKey ?? null,
      });
  const sudo = machine.privilege === 'root' || machine.privilege === 'sudo';
  const environments = linkedEnvironments(mock, serverId);
  return {
    files,
    sites: [...machine.sites.values()].map((site) => structuredClone(site)),
    workers: structuredClone(machine.workers),
    cron: [...machine.files]
      .filter(([, file]) => file.area === 'cron')
      .map(([path, file]) => {
        const env =
          environments.find((e) => e.settings !== null && cronPath(e.settings.path) === path) ?? null;
        return {
          path,
          scheduler: file.body.includes('schedule:run'),
          jobs: (env?.settings?.cron ?? []).map((job) => ({ schedule: job.schedule, command: job.command })),
          environment: env && { projectId: env.projectId, environmentKey: env.environmentKey },
        };
      }),
    firewall: sudo ? structuredClone(machine.firewall) : null,
    certificates: sudo ? structuredClone(machine.certificates) : null,
    environments: environments.map(({ projectId, environmentKey, projectName }) => ({
      projectId,
      environmentKey,
      projectName,
    })),
  };
}

// ── The deploy scenario ───────────────────────────────────────────────────────────────────────────────────────────

/** shop-staging as the scenario leaves it; shop-prod's sudo asks for a password. */
export function seedMachines(mock: MockState): void {
  if (mock.savedServers.has(SAVED_SERVER_IDS.shopProd))
    machineOf(mock, SAVED_SERVER_IDS.shopProd).privilege = 'sudoPassword';
  if (!mock.savedServers.has(SAVED_SERVER_IDS.shopStaging)) return;
  const machine = machineOf(mock, SAVED_SERVER_IDS.shopStaging);
  const env = linkedEnvironments(mock, SAVED_SERVER_IDS.shopStaging).find(
    (e) => e.projectId === PROJECT_IDS.shop && e.environmentKey === 'staging',
  );
  const settings = env?.settings;
  if (!env || !settings?.site) return;
  const owner = {
    projectId: env.projectId,
    environmentKey: env.environmentKey,
    projectName: env.projectName,
  };
  const name = managedName(settings.path);
  machine.services = [
    { id: 'mysql', installed: true, active: true, version: SERVICE_VERSIONS.mysql },
    { id: 'redis', installed: true, active: true, version: SERVICE_VERSIONS.redis },
  ];
  machine.certificates = [
    {
      name,
      domains: [...settings.site.domains],
      expiresAt: new Date(mock.now().getTime() + 64 * 24 * 3_600_000).toISOString(),
    },
  ];
  for (const file of environmentFiles(machine, env)) {
    // The worker's file is from before the project file asked for 2 processes: out of date.
    const recorded = file.area === 'workers' ? file.body.replace(/^numprocs=\d+$/m, 'numprocs=1') : file.body;
    // The nginx file was edited on the server: hand-edited.
    const body = file.path.startsWith('/etc/nginx/')
      ? recorded.replace('    index index.php;\n', '    index index.php;\n    add_header X-Debug 1;\n')
      : recorded;
    machine.files.set(file.path, { body, recorded, area: file.area, owner });
  }
  machine.files.set(RENEWAL_HOOK, { ...renewalHook(), recorded: renewalHook().body, owner: null });
  machine.sites.set(name, {
    name,
    domains: [...settings.site.domains],
    root: `${settings.path}/current/public`,
    php: sitePhp(env),
    tls: true,
    enabled: true,
    environment: { projectId: env.projectId, environmentKey: env.environmentKey },
  });
  machine.workers = (settings.workers ?? []).map((worker) => ({
    program: `${name}-${worker.name}`,
    processes: 1,
    running: 1,
    environment: { projectId: env.projectId, environmentKey: env.environmentKey },
  }));
  machine.firewall.rules = [
    { action: 'allow', port: 22, toPort: null, proto: 'tcp', from: 'any', comment: 'ssh' },
    { action: 'allow', port: 80, toPort: null, proto: 'tcp', from: 'any', comment: 'http' },
    { action: 'allow', port: 443, toPort: null, proto: 'tcp', from: 'any', comment: 'https' },
  ];
}
