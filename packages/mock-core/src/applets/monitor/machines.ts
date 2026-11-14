import type {
  MonitorAlert,
  MonitorDisk,
  MonitorErrorStatus,
  MonitorLogKind,
  MonitorLogLevel,
  MonitorLogSource,
  MonitorMetric,
  MonitorPrivilege,
  MonitorService,
  MonitorUpdates,
} from '@suite/contracts';

// The fake machines behind the monitor mock (monitor applet design §5, the monitor applet's design boards): web-1, a
// production web server that needs a reboot for a new kernel and has 4 security updates waiting; staging-1, whose
// shop-queue worker Supervisor gave up on; db-1, a healthy database server reached through web-1; and a plain, healthy
// Ubuntu for any other saved Server. Times are minutes before "now"; the logs' text is already redacted, as the core
// stores it ([redacted], §4.5).

export type MachineKey = 'web-1' | 'db-1' | 'staging-1' | 'generic';

/** A minutes-ago clock: `ago(5)` is five minutes before the seed's now, as an ISO time. */
export type Ago = (minutes: number) => string;

/** A log source as the machine has it; whether the login can read it depends on the login (views.ts). */
export interface SourceDef {
  id: string;
  kind: MonitorLogKind;
  origin: MonitorLogSource['origin'];
  label: string;
  locator: string;
  maskedBy: MonitorLogSource['maskedBy'];
  /** `adm`: root:adm 0640, so a login outside `adm` and without sudo can't read it. */
  needs: 'adm' | null;
}

/** An error group the machine's logs have built up. */
export interface GroupDef {
  key: string;
  sourceId: string;
  kind: MonitorLogKind;
  title: string;
  culprit: string | null;
  count: number;
  /** The last 24 hours, oldest first. */
  hourly: number[];
  firstSeen: number;
  lastSeen: number;
  status: MonitorErrorStatus;
  regressed: number | null;
  firstRelease: string | null;
  lastRelease: string | null;
  message: string;
  detail: string | null;
}

/** A line the machine writes, now and then; `group` joins it to a group when it is an error. */
export interface LineDef {
  sourceId: string;
  level: MonitorLogLevel;
  message: string;
  detail?: string;
  group?: string;
  /** How often, against the machine's other lines. */
  weight: number;
}

/** An alert in the machine's history, as the rules opened it. */
export type AlertDef = Pick<MonitorAlert, 'ruleId' | 'subject' | 'severity' | 'title' | 'body'> & {
  state: 'firing' | 'resolved';
  opened: number;
  changed: number;
};

export interface Machine {
  key: MachineKey;
  os: { id: string; version: string; pretty: string };
  kernel: string;
  bootedDaysAgo: number;
  cores: number;
  memoryBytes: number;
  virtualization: string | null;
  disks: MonitorDisk[];
  topProcesses: { name: string; cpuPct: number; memPct: number }[];
  /** Each metric's typical value (§4.12's units: %, load, bytes a second, a minute's requests, ms); none: not read. */
  base: Partial<Record<MonitorMetric, number>>;
  /** The series of metrics that have one: disks by mount, the network by interface, I/O by device. */
  interfaces: string[];
  devices: string[];
  /** What the `deploy` login can do there (§4.2); root can do everything. */
  deployAccess: { privilege: MonitorPrivilege; adm: boolean; journal: boolean; appUser: boolean };
  services(ago: Ago): MonitorService[];
  sources: SourceDef[];
  groups: GroupDef[];
  lines: LineDef[];
  /** The newest lines, seconds old, as the board shows them. */
  recent: (LineDef & { secondsAgo: number })[];
  updates(ago: Ago): MonitorUpdates;
  alerts: AlertDef[];
  /** Times it couldn't be reached, besides the hours the app was closed. */
  unreachable: { from: number; to: number }[];
  watchedDaysAgo: number;
}

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const DAY = 24 * 60;

const disk = (mount: string, sizeGiB: number, usedPct: number, inodesPct: number): MonitorDisk => ({
  mount,
  type: 'ext4',
  sizeBytes: Math.round(sizeGiB * GiB),
  usedBytes: Math.round((sizeGiB * GiB * usedPct) / 100),
  inodesPct,
});

/** A service in the shape services.list answers; the rest of its fields are the common case. */
const service = (
  fields: Partial<MonitorService> & Pick<MonitorService, 'id' | 'kind' | 'name'>,
): MonitorService => ({
  state: 'running',
  since: null,
  restarts: null,
  memoryBytes: null,
  lastResult: null,
  pinned: false,
  watched: true,
  logSourceIds: [],
  ...fields,
});

const source = (
  fields: Omit<SourceDef, 'maskedBy' | 'needs' | 'origin'> & Partial<SourceDef>,
): SourceDef => ({
  origin: 'file',
  maskedBy: 'shape',
  needs: null,
  ...fields,
});

/** Laravel's own frames, then the vendor's, cut as the core cuts a detail (`+ N more frames`). */
const trace = (frames: string[], more: number): string =>
  `${frames.map((frame, i) => `#${i} ${frame}`).join('\n')}\n+ ${more} more frames`;

const DUPLICATE_ORDER = trace(
  [
    'app/Http/Controllers/CheckoutController.php(64): CheckoutController->store()',
    'app/Actions/PlaceOrder.php(31): PlaceOrder->handle()',
    'app/Models/Order.php(118): Order::createWithReference()',
    'vendor/laravel/framework/src/Illuminate/Database/Connection.php(825): Connection->runQueryCallback()',
    'vendor/laravel/framework/src/Illuminate/Database/Connection.php(571): Connection->statement()',
  ],
  41,
);

/** The apt-get line a user runs for a list of packages (D19: Phase 1 only shows it). */
export const aptCommand = (names: string[]): string | null =>
  names.length === 0 ? null : `sudo apt-get install --only-upgrade ${names.join(' ')}`;

const pending = (
  ago: Ago,
  name: string,
  from: string,
  to: string,
  days: number,
  security = true,
  phased = false,
) => ({
  name,
  from,
  to,
  security,
  origin: security ? 'noble-security' : 'noble-updates',
  phased,
  firstSeenAt: ago(days * DAY),
});

const UBUNTU = { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' };

/** The web server's usual sources: nginx, PHP-FPM, the app's Laravel log and its worker, the journal. */
const webSources = (worker: string): SourceDef[] => [
  source({
    id: 'nginx-access',
    kind: 'nginxAccess',
    label: 'nginx access',
    locator: '/var/log/nginx/shop.access.log',
  }),
  source({
    id: 'nginx-error',
    kind: 'nginxError',
    label: 'nginx error',
    locator: '/var/log/nginx/shop.error.log',
  }),
  source({ id: 'php-fpm', kind: 'phpFpm', label: 'PHP-FPM', locator: '/var/log/php8.3-fpm.log' }),
  source({
    id: 'laravel',
    kind: 'laravel',
    label: 'Laravel',
    locator: '/home/deploy/shop/shared/storage/logs/laravel.log',
    maskedBy: 'env',
  }),
  source({
    id: worker,
    kind: 'worker',
    label: worker,
    locator: `/home/deploy/shop/shared/storage/logs/${worker}.log`,
    maskedBy: 'env',
  }),
  source({ id: 'journal', kind: 'journal', origin: 'journal', label: 'Journal', locator: 'systemd journal' }),
  source({ id: 'mysql', kind: 'mysql', label: 'MySQL', locator: '/var/log/mysql/error.log', needs: 'adm' }),
  source({ id: 'auth', kind: 'auth', label: 'auth.log', locator: '/var/log/auth.log', needs: 'adm' }),
];

/** What every web server keeps writing between its errors. */
const WEB_LINES: LineDef[] = [
  { sourceId: 'nginx-access', level: 2, message: 'GET /checkout 200 · 182 ms', weight: 6 },
  { sourceId: 'nginx-access', level: 2, message: 'POST /cart/items 201 · 96 ms', weight: 5 },
  { sourceId: 'nginx-access', level: 2, message: 'GET /products/blue-mug 200 · 41 ms', weight: 6 },
  { sourceId: 'nginx-access', level: 2, message: 'GET /login?token=[redacted] 302 · 12 ms', weight: 2 },
  { sourceId: 'nginx-access', level: 3, message: 'GET /wp-login.php 404 · 3 ms', weight: 2 },
  { sourceId: 'shop-queue', level: 2, message: 'Processing: App\\Jobs\\SendOrderConfirmation', weight: 3 },
  {
    sourceId: 'shop-queue',
    level: 2,
    message: 'Processed: App\\Jobs\\SendOrderConfirmation (412 ms)',
    weight: 3,
  },
  {
    sourceId: 'journal',
    level: 2,
    message: 'systemd[1]: Started phpsessionclean.service - Clean php session files.',
    weight: 1,
  },
  {
    sourceId: 'php-fpm',
    level: 3,
    message: '[pool www] seems busy (you may need to increase pm.start_servers), spawning 8 children',
    weight: 1,
  },
  {
    sourceId: 'laravel',
    level: 3,
    message: 'Payment gateway answered slowly: 2.4 s for POST /v1/charges',
    weight: 1,
  },
];

const WEB_1: Machine = {
  key: 'web-1',
  os: UBUNTU,
  kernel: '6.8.0-45-generic',
  bootedDaysAgo: 41,
  cores: 2,
  memoryBytes: Math.round(3.8 * GiB),
  virtualization: 'kvm',
  disks: [disk('/', 75, 72, 18), disk('/boot', 1.8, 34, 1)],
  topProcesses: [
    { name: 'php-fpm8.3', cpuPct: 14, memPct: 10.6 },
    { name: 'mysqld', cpuPct: 6, memPct: 20.1 },
    { name: 'nginx', cpuPct: 2, memPct: 1 },
    { name: 'redis-server', cpuPct: 1, memPct: 0.6 },
    { name: 'supervisord', cpuPct: 0.4, memPct: 0.5 },
  ],
  base: {
    'cpu.busy': 23,
    'cpu.iowait': 1.2,
    'cpu.steal': 0.3,
    'load.1': 0.84,
    'mem.used': 61,
    'swap.used': 4,
    'disk.used': 72,
    'disk.inodes': 18,
    'net.rx': 390_000,
    'net.tx': 160_000,
    'io.read': 210_000,
    'io.write': 420_000,
    'psi.cpu': 2,
    'psi.memory': 0.4,
    'psi.io': 1.1,
    procs: 186,
    'http.requests': 186,
    'http.4xx': 3,
    'http.5xx': 0.23,
    'http.p50': 95,
    'http.p95': 420,
    'log.errors': 0.08,
  },
  interfaces: ['eth0'],
  devices: ['vda'],
  deployAccess: { privilege: 'sudoPassword', adm: false, journal: true, appUser: true },
  services: (ago) => [
    service({
      id: 'nginx.service',
      kind: 'systemd',
      name: 'nginx',
      since: ago(41 * DAY),
      memoryBytes: 38 * MiB,
      logSourceIds: ['nginx-access', 'nginx-error'],
    }),
    service({
      id: 'php8.3-fpm.service',
      kind: 'systemd',
      name: 'php8.3-fpm',
      since: ago(41 * DAY),
      memoryBytes: 412 * MiB,
      logSourceIds: ['php-fpm'],
    }),
    service({
      id: 'mysql.service',
      kind: 'systemd',
      name: 'mysql',
      since: ago(41 * DAY),
      memoryBytes: 780 * MiB,
      logSourceIds: ['mysql'],
    }),
    service({
      id: 'redis-server.service',
      kind: 'systemd',
      name: 'redis-server',
      since: ago(41 * DAY),
      memoryBytes: 22 * MiB,
    }),
    service({
      id: 'supervisor:shop-queue',
      kind: 'supervisor',
      name: 'shop-queue',
      since: ago(2 * DAY),
      restarts: 0,
      memoryBytes: 96 * MiB,
      logSourceIds: ['shop-queue'],
    }),
    service({
      id: 'phpsessionclean.timer',
      kind: 'timer',
      name: 'phpsessionclean',
      since: ago(41 * DAY),
      lastResult: 'success',
      watched: false,
    }),
    service({
      id: 'certbot.timer',
      kind: 'timer',
      name: 'certbot',
      since: ago(41 * DAY),
      lastResult: 'success',
      watched: false,
    }),
  ],
  sources: webSources('shop-queue'),
  groups: [
    {
      key: 'duplicate-order',
      sourceId: 'laravel',
      kind: 'laravel',
      title: "QueryException: Duplicate entry for key 'orders_reference_unique'",
      culprit: 'CheckoutController@store',
      count: 1284,
      hourly: [1, 0, 0, 0, 1, 0, 1, 2, 4, 4, 3, 4, 5, 4, 3, 2, 4, 3, 2, 1, 1, 1, 3, 2],
      firstSeen: 3 * DAY,
      lastSeen: 2,
      status: 'open',
      regressed: 20 * 60,
      firstRelease: 'a1c09f2',
      lastRelease: 'e5e7219',
      message:
        "SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry '[redacted]' for key 'orders_reference_unique'",
      detail: DUPLICATE_ORDER,
    },
    {
      key: 'vat-rate',
      sourceId: 'laravel',
      kind: 'laravel',
      title: 'ErrorException: Undefined array key "vat_rate"',
      culprit: 'TaxCalculator.php:48',
      count: 37,
      hourly: [...Array<number>(22).fill(0), 21, 16],
      firstSeen: 120,
      lastSeen: 18,
      status: 'open',
      regressed: null,
      firstRelease: 'e5e7219',
      lastRelease: 'e5e7219',
      message: 'Undefined array key "vat_rate"',
      detail: trace(
        [
          'app/Support/TaxCalculator.php(48): TaxCalculator->rateFor()',
          'app/Actions/PlaceOrder.php(27): PlaceOrder->handle()',
        ],
        38,
      ),
    },
    {
      key: 'upstream-timeout',
      sourceId: 'nginx-error',
      kind: 'nginxError',
      title: 'upstream timed out while reading response header',
      culprit: 'GET /api/stock',
      count: 212,
      hourly: [1, 0, 0, 0, 0, 0, 1, 1, 2, 1, 0, 1, 2, 1, 1, 0, 1, 2, 1, 0, 1, 0, 1, 1],
      firstSeen: 9 * DAY,
      lastSeen: 1,
      status: 'open',
      regressed: null,
      firstRelease: null,
      lastRelease: null,
      message:
        'upstream timed out (110: Connection timed out) while reading response header from upstream, request: "GET /api/stock HTTP/2.0"',
      detail: null,
    },
    {
      key: 'redis-refused',
      sourceId: 'shop-queue',
      kind: 'worker',
      title: 'RedisException: Connection refused',
      culprit: 'RedisQueue.php:162',
      count: 6,
      hourly: [...Array<number>(20).fill(0), 6, 0, 0, 0],
      firstSeen: 3 * 60,
      lastSeen: 3 * 60,
      status: 'open',
      regressed: null,
      firstRelease: 'e5e7219',
      lastRelease: 'e5e7219',
      message: 'Connection refused',
      detail: trace(
        ['vendor/laravel/framework/src/Illuminate/Queue/RedisQueue.php(162): RedisQueue->pop()'],
        12,
      ),
    },
    {
      key: 'coupon-missing',
      sourceId: 'laravel',
      kind: 'laravel',
      title: 'ModelNotFoundException: No query results for model [App\\Models\\Coupon]',
      culprit: 'CouponController@apply',
      count: 58,
      hourly: Array<number>(24).fill(0),
      firstSeen: 12 * DAY,
      lastSeen: 4 * DAY,
      status: 'resolved',
      regressed: null,
      firstRelease: '7d1b3a0',
      lastRelease: 'a1c09f2',
      message: 'No query results for model [App\\Models\\Coupon] [redacted]',
      detail: null,
    },
    {
      key: 'offset-string',
      sourceId: 'laravel',
      kind: 'laravel',
      title: 'TypeError: Cannot access offset of type string on string',
      culprit: 'CartPresenter.php:22',
      count: 9,
      hourly: Array<number>(24).fill(0),
      firstSeen: 8 * DAY,
      lastSeen: 6 * DAY,
      status: 'resolved',
      regressed: null,
      firstRelease: '7d1b3a0',
      lastRelease: '7d1b3a0',
      message: 'Cannot access offset of type string on string',
      detail: null,
    },
    {
      key: 'upstream-refused',
      sourceId: 'nginx-error',
      kind: 'nginxError',
      title: 'connect() failed (111: Connection refused) while connecting to upstream',
      culprit: 'GET /',
      count: 31,
      hourly: Array<number>(24).fill(0),
      firstSeen: 14 * DAY,
      lastSeen: 14 * DAY - 30,
      status: 'resolved',
      regressed: null,
      firstRelease: null,
      lastRelease: null,
      message:
        'connect() failed (111: Connection refused) while connecting to upstream, request: "GET / HTTP/2.0"',
      detail: null,
    },
    {
      key: 'dynamic-property',
      sourceId: 'php-fpm',
      kind: 'phpFpm',
      title: 'Creation of dynamic property is deprecated',
      culprit: 'LegacyExport.php:12',
      count: 940,
      hourly: Array<number>(24).fill(0),
      firstSeen: 30 * DAY,
      lastSeen: 2 * DAY,
      status: 'ignored',
      regressed: null,
      firstRelease: null,
      lastRelease: null,
      message: 'PHP Deprecated: Creation of dynamic property LegacyExport::$rows is deprecated',
      detail: null,
    },
  ],
  lines: [
    ...WEB_LINES,
    {
      sourceId: 'laravel',
      level: 4,
      message:
        "QueryException: SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry '[redacted]' for key 'orders_reference_unique'",
      detail: DUPLICATE_ORDER,
      group: 'duplicate-order',
      weight: 2,
    },
    {
      sourceId: 'nginx-error',
      level: 4,
      message:
        'upstream timed out (110: Connection timed out) while reading response header from upstream, request: "GET /api/stock HTTP/2.0"',
      group: 'upstream-timeout',
      weight: 1,
    },
  ],
  recent: [
    { sourceId: 'nginx-access', level: 2, message: 'GET /checkout 200 · 182 ms', weight: 0, secondsAgo: 2 },
    { sourceId: 'nginx-access', level: 2, message: 'POST /cart/items 201 · 96 ms', weight: 0, secondsAgo: 3 },
    {
      sourceId: 'laravel',
      level: 4,
      message:
        "QueryException: SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry '[redacted]' for key 'orders_reference_unique'",
      detail: DUPLICATE_ORDER,
      group: 'duplicate-order',
      weight: 0,
      secondsAgo: 5,
    },
    {
      sourceId: 'php-fpm',
      level: 3,
      message: '[pool www] seems busy (you may need to increase pm.start_servers), spawning 8 children',
      weight: 0,
      secondsAgo: 9,
    },
    {
      sourceId: 'shop-queue',
      level: 2,
      message: 'Processed: App\\Jobs\\SendOrderConfirmation (412 ms)',
      weight: 0,
      secondsAgo: 16,
    },
    {
      sourceId: 'shop-queue',
      level: 2,
      message: 'Processing: App\\Jobs\\SendOrderConfirmation',
      weight: 0,
      secondsAgo: 17,
    },
    {
      sourceId: 'nginx-error',
      level: 4,
      message:
        'upstream timed out (110: Connection timed out) while reading response header from upstream, request: "GET /api/stock HTTP/2.0"',
      group: 'upstream-timeout',
      weight: 0,
      secondsAgo: 29,
    },
    {
      sourceId: 'journal',
      level: 2,
      message: 'systemd[1]: Started phpsessionclean.service - Clean php session files.',
      weight: 0,
      secondsAgo: 38,
    },
    {
      sourceId: 'nginx-access',
      level: 2,
      message: 'GET /login?token=[redacted] 302 · 12 ms',
      weight: 0,
      secondsAgo: 50,
    },
    {
      sourceId: 'laravel',
      level: 3,
      message: 'Payment gateway answered slowly: 2.4 s for POST /v1/charges',
      weight: 0,
      secondsAgo: 58,
    },
  ],
  updates: (ago) => {
    const security = [
      pending(ago, 'libssl3t64', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', 5),
      pending(ago, 'openssl', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', 5),
      pending(ago, 'libcurl4t64', '8.5.0-2ubuntu10.4', '8.5.0-2ubuntu10.5', 4),
      pending(ago, 'sudo', '1.9.15p5-3ubuntu5', '1.9.15p5-3ubuntu5.24.04.1', 1),
    ];
    const other = [
      ['tzdata', '2024a-3ubuntu1.1', '2024b-0ubuntu0.24.04'],
      ['systemd', '255.4-1ubuntu8.4', '255.4-1ubuntu8.5'],
      ['libsystemd0', '255.4-1ubuntu8.4', '255.4-1ubuntu8.5'],
      ['udev', '255.4-1ubuntu8.4', '255.4-1ubuntu8.5'],
      ['cloud-init', '24.3.1-0ubuntu0~24.04.1', '24.3.1-0ubuntu0~24.04.2'],
      ['snapd', '2.65.3+24.04', '2.66.1+24.04'],
      ['ubuntu-pro-client', '34~24.04', '35~24.04'],
      ['apport', '2.28.1-0ubuntu3.1', '2.28.1-0ubuntu3.3'],
      ['python3-apport', '2.28.1-0ubuntu3.1', '2.28.1-0ubuntu3.3'],
      ['landscape-common', '24.02-0ubuntu5', '24.02-0ubuntu5.1'],
      ['libnghttp2-14', '1.59.0-1ubuntu0.1', '1.59.0-1ubuntu0.2'],
      ['linux-firmware', '20240318.git3b128b60-0ubuntu2.5', '20240318.git3b128b60-0ubuntu2.6'],
    ].map(([name, from, to], i) => pending(ago, name!, from!, to!, 2, false, i === 5));
    return {
      family: 'apt',
      checkedAt: ago(1),
      listsUpdatedAt: ago(3 * 60),
      pending: [...security, ...other],
      held: [],
      removals: 0,
      kernel: {
        running: '6.8.0-45-generic',
        newestInstalled: '6.8.0-49-generic',
        pending: null,
        rebootRequired: true,
        rebootPackages: ['linux-image-6.8.0-49-generic', 'linux-base'],
        livepatch: null,
      },
      needsRestart: { checked: true, services: ['nginx', 'php8.3-fpm', 'mysql'] },
      unattended: { installed: true, enabled: false, lastRunAt: ago(42 * DAY), lastOutcome: 'ok' },
      copyCommand: aptCommand(security.map((update) => update.name)),
    };
  },
  alerts: [
    {
      ruleId: 'kernel',
      subject: null,
      severity: 'high',
      state: 'firing',
      title: 'Reboot needed for kernel 6.8.0-49',
      body: 'web-1 runs 6.8.0-45-generic; 6.8.0-49-generic is installed. linux-image-6.8.0-49-generic and linux-base asked for the reboot.',
      opened: 6 * DAY,
      changed: 3,
    },
    {
      ruleId: 'securityUpdates',
      subject: null,
      severity: 'high',
      state: 'firing',
      title: '4 security updates waiting up to 5 days',
      body: 'libssl3t64, openssl, libcurl4t64 and sudo.',
      opened: 2 * DAY,
      changed: 2 * DAY,
    },
    {
      ruleId: 'newErrorGroup',
      subject: 'vat-rate',
      severity: 'medium',
      state: 'resolved',
      title: 'New error: ErrorException: Undefined array key "vat_rate"',
      body: 'First seen in Laravel on release e5e7219.',
      opened: 120,
      changed: 60,
    },
  ],
  unreachable: [],
  watchedDaysAgo: 40,
};

const DB_1: Machine = {
  key: 'db-1',
  os: UBUNTU,
  kernel: '6.8.0-49-generic',
  bootedDaysAgo: 12,
  cores: 4,
  memoryBytes: Math.round(7.8 * GiB),
  virtualization: 'kvm',
  disks: [disk('/', 40, 41, 6), disk('/var/lib/mysql', 200, 36, 1)],
  topProcesses: [
    { name: 'mysqld', cpuPct: 3.2, memPct: 68 },
    { name: 'systemd-journald', cpuPct: 0.2, memPct: 0.4 },
    { name: 'sshd', cpuPct: 0.1, memPct: 0.1 },
  ],
  base: {
    'cpu.busy': 4,
    'cpu.iowait': 0.6,
    'cpu.steal': 0.1,
    'load.1': 0.32,
    'mem.used': 71,
    'swap.used': 0,
    'disk.used': 41,
    'disk.inodes': 6,
    'net.rx': 120_000,
    'net.tx': 310_000,
    'io.read': 90_000,
    'io.write': 640_000,
    'psi.cpu': 0.3,
    'psi.memory': 0.1,
    'psi.io': 0.8,
    procs: 112,
    'log.errors': 0,
  },
  interfaces: ['eth0'],
  devices: ['vda', 'vdb'],
  deployAccess: { privilege: 'sudoPassword', adm: true, journal: true, appUser: false },
  services: (ago) => [
    service({
      id: 'mysql.service',
      kind: 'systemd',
      name: 'mysql',
      since: ago(12 * DAY),
      memoryBytes: Math.round(5.3 * GiB),
      logSourceIds: ['mysql', 'mysql-slow'],
    }),
    service({
      id: 'mysql-backup.timer',
      kind: 'timer',
      name: 'mysql-backup',
      since: ago(12 * DAY),
      lastResult: 'success',
      pinned: true,
    }),
    service({
      id: 'logrotate.timer',
      kind: 'timer',
      name: 'logrotate',
      since: ago(12 * DAY),
      lastResult: 'success',
      watched: false,
    }),
  ],
  sources: [
    source({ id: 'mysql', kind: 'mysql', label: 'MySQL', locator: '/var/log/mysql/error.log', needs: 'adm' }),
    source({
      id: 'mysql-slow',
      kind: 'mysql',
      label: 'MySQL slow queries',
      locator: '/var/log/mysql/mysql-slow.log',
      needs: 'adm',
    }),
    source({
      id: 'journal',
      kind: 'journal',
      origin: 'journal',
      label: 'Journal',
      locator: 'systemd journal',
    }),
    source({ id: 'auth', kind: 'auth', label: 'auth.log', locator: '/var/log/auth.log', needs: 'adm' }),
  ],
  groups: [],
  lines: [
    {
      sourceId: 'journal',
      level: 2,
      message: 'systemd[1]: Started mysql-backup.service - Nightly MySQL dump.',
      weight: 1,
    },
    {
      sourceId: 'auth',
      level: 2,
      message: 'sshd[2214]: Accepted publickey for deploy from 10.0.0.4 port 51022 ssh2',
      weight: 2,
    },
    {
      sourceId: 'mysql',
      level: 3,
      message:
        "[Warning] [MY-010055] [Server] IP address '10.0.0.9' could not be resolved: Name or service not known",
      weight: 1,
    },
    {
      sourceId: 'mysql-slow',
      level: 3,
      message: 'Query_time: 2.31 SELECT * FROM orders WHERE created_at > ? ORDER BY id',
      weight: 1,
    },
  ],
  recent: [],
  updates: (ago) => ({
    family: 'apt',
    checkedAt: ago(1),
    listsUpdatedAt: ago(2 * 60),
    pending: [],
    held: [],
    removals: 0,
    kernel: {
      running: '6.8.0-49-generic',
      newestInstalled: '6.8.0-49-generic',
      pending: null,
      rebootRequired: false,
      rebootPackages: [],
      livepatch: null,
    },
    needsRestart: { checked: true, services: [] },
    unattended: { installed: true, enabled: true, lastRunAt: ago(9 * 60), lastOutcome: 'ok' },
    copyCommand: null,
  }),
  alerts: [
    {
      ruleId: 'memory',
      subject: null,
      severity: 'medium',
      state: 'resolved',
      title: 'Memory low on db-1',
      body: 'Less than 10% of memory was available for 3 samples in a row.',
      opened: 3 * DAY + 40,
      changed: 3 * DAY,
    },
  ],
  unreachable: [],
  watchedDaysAgo: 40,
};

const STAGING_1: Machine = {
  key: 'staging-1',
  os: UBUNTU,
  kernel: '6.8.0-49-generic',
  bootedDaysAgo: 12,
  cores: 2,
  memoryBytes: Math.round(3.8 * GiB),
  virtualization: 'kvm',
  disks: [disk('/', 60, 48, 9)],
  topProcesses: [
    { name: 'mysqld', cpuPct: 2.1, memPct: 13.2 },
    { name: 'php-fpm8.3', cpuPct: 1.4, memPct: 7.4 },
    { name: 'meilisearch', cpuPct: 0.9, memPct: 3.1 },
    { name: 'nginx', cpuPct: 0.3, memPct: 1 },
  ],
  base: {
    'cpu.busy': 8,
    'cpu.iowait': 0.4,
    'cpu.steal': 0.2,
    'load.1': 0.2,
    'mem.used': 54,
    'swap.used': 1,
    'disk.used': 48,
    'disk.inodes': 9,
    'net.rx': 40_000,
    'net.tx': 22_000,
    'io.read': 30_000,
    'io.write': 80_000,
    'psi.cpu': 0.4,
    'psi.memory': 0.1,
    'psi.io': 0.3,
    procs: 164,
    'http.requests': 12,
    'http.4xx': 0.4,
    'http.5xx': 0.05,
    'http.p50': 120,
    'http.p95': 610,
    'log.errors': 0.02,
  },
  interfaces: ['eth0'],
  devices: ['vda'],
  deployAccess: { privilege: 'sudoPassword', adm: false, journal: true, appUser: true },
  services: (ago) => [
    service({
      id: 'nginx.service',
      kind: 'systemd',
      name: 'nginx',
      since: ago(12 * DAY),
      memoryBytes: 38 * MiB,
      logSourceIds: ['nginx-access', 'nginx-error'],
    }),
    service({
      id: 'php8.3-fpm.service',
      kind: 'systemd',
      name: 'php8.3-fpm',
      since: ago(155),
      memoryBytes: 286 * MiB,
      logSourceIds: ['php-fpm'],
    }),
    service({
      id: 'mysql.service',
      kind: 'systemd',
      name: 'mysql',
      since: ago(12 * DAY),
      memoryBytes: 512 * MiB,
      logSourceIds: ['mysql'],
    }),
    service({
      id: 'redis-server.service',
      kind: 'systemd',
      name: 'redis-server',
      since: ago(12 * DAY),
      memoryBytes: 9 * MiB,
    }),
    service({
      id: 'supervisor:shop-queue',
      kind: 'supervisor',
      name: 'shop-queue',
      state: 'failed',
      since: ago(8),
      restarts: 3,
      logSourceIds: ['shop-queue'],
    }),
    service({
      id: 'supervisor:shop-reverb',
      kind: 'supervisor',
      name: 'shop-reverb',
      since: ago(155),
      restarts: 0,
      memoryBytes: 64 * MiB,
      logSourceIds: ['shop-reverb'],
    }),
    service({
      id: 'docker:meilisearch',
      kind: 'docker',
      name: 'meilisearch',
      since: ago(5 * DAY),
      memoryBytes: 120 * MiB,
    }),
    service({
      id: 'docker:mailpit',
      kind: 'docker',
      name: 'mailpit',
      since: ago(5 * DAY),
      memoryBytes: 14 * MiB,
    }),
    service({
      id: 'phpsessionclean.timer',
      kind: 'timer',
      name: 'phpsessionclean',
      since: ago(12 * DAY),
      lastResult: 'success',
      watched: false,
    }),
    service({
      id: 'logrotate.timer',
      kind: 'timer',
      name: 'logrotate',
      since: ago(12 * DAY),
      lastResult: 'success',
      watched: false,
    }),
  ],
  sources: [
    ...webSources('shop-queue'),
    source({
      id: 'shop-reverb',
      kind: 'worker',
      label: 'shop-reverb',
      locator: '/home/deploy/shop/shared/storage/logs/shop-reverb.log',
      maskedBy: 'env',
    }),
  ],
  groups: [
    {
      key: 'redis-refused',
      sourceId: 'shop-queue',
      kind: 'worker',
      title: 'RedisException: Connection refused',
      culprit: 'RedisQueue.php:162',
      count: 14,
      hourly: [...Array<number>(23).fill(0), 14],
      firstSeen: 40,
      lastSeen: 8,
      status: 'open',
      regressed: null,
      firstRelease: 'e5e7219',
      lastRelease: 'e5e7219',
      message: 'Connection refused',
      detail: trace(
        ['vendor/laravel/framework/src/Illuminate/Queue/RedisQueue.php(162): RedisQueue->pop()'],
        12,
      ),
    },
    {
      key: 'sync-stock-attempts',
      sourceId: 'shop-queue',
      kind: 'worker',
      title: 'MaxAttemptsExceededException: App\\Jobs\\SyncStock has been attempted too many times',
      culprit: 'App\\Jobs\\SyncStock',
      count: 2,
      hourly: [...Array<number>(23).fill(0), 2],
      firstSeen: 35,
      lastSeen: 10,
      status: 'open',
      regressed: null,
      firstRelease: 'e5e7219',
      lastRelease: 'e5e7219',
      message: 'App\\Jobs\\SyncStock has been attempted too many times.',
      detail: null,
    },
  ],
  lines: [
    { sourceId: 'nginx-access', level: 2, message: 'GET /admin/orders 200 · 210 ms', weight: 3 },
    { sourceId: 'nginx-access', level: 2, message: 'GET /up 200 · 4 ms', weight: 4 },
    {
      sourceId: 'shop-reverb',
      level: 2,
      message: 'Connection established: 4 clients on orders.updated',
      weight: 1,
    },
    {
      sourceId: 'journal',
      level: 2,
      message:
        'supervisord[812]: INFO gave up: shop-queue entered FATAL state, too many start retries too quickly',
      weight: 1,
    },
  ],
  recent: [],
  updates: (ago) => {
    const security = [
      pending(ago, 'libssl3t64', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', 1),
      pending(ago, 'openssl', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', 1),
      pending(ago, 'libcurl4t64', '8.5.0-2ubuntu10.4', '8.5.0-2ubuntu10.5', 1),
      pending(ago, 'sudo', '1.9.15p5-3ubuntu5', '1.9.15p5-3ubuntu5.24.04.1', 1),
      pending(ago, 'libexpat1', '2.6.1-2build1', '2.6.1-2ubuntu0.1', 1),
      pending(ago, 'python3.12', '3.12.3-1ubuntu0.2', '3.12.3-1ubuntu0.3', 1),
      pending(ago, 'libpython3.12t64', '3.12.3-1ubuntu0.2', '3.12.3-1ubuntu0.3', 1),
      pending(ago, 'vim-tiny', '2:9.1.0016-1ubuntu7.3', '2:9.1.0016-1ubuntu7.4', 1),
      pending(ago, 'vim-common', '2:9.1.0016-1ubuntu7.3', '2:9.1.0016-1ubuntu7.4', 1),
    ];
    return {
      family: 'apt',
      checkedAt: ago(1),
      listsUpdatedAt: ago(5 * 60),
      pending: [...security, pending(ago, 'tzdata', '2024a-3ubuntu1.1', '2024b-0ubuntu0.24.04', 1, false)],
      held: ['mysql-server-8.0'],
      removals: 0,
      kernel: {
        running: '6.8.0-49-generic',
        newestInstalled: '6.8.0-49-generic',
        pending: null,
        rebootRequired: false,
        rebootPackages: [],
        livepatch: null,
      },
      needsRestart: { checked: true, services: [] },
      unattended: { installed: true, enabled: true, lastRunAt: ago(DAY - 30), lastOutcome: 'ok' },
      copyCommand: aptCommand(security.map((update) => update.name)),
    };
  },
  alerts: [
    {
      ruleId: 'serviceDown',
      subject: 'shop-queue',
      severity: 'critical',
      state: 'firing',
      title: 'shop-queue is down',
      body: 'Supervisor stopped shop-queue after 3 restarts.',
      opened: 8,
      changed: 8,
    },
  ],
  unreachable: [{ from: 3 * DAY + 40, to: 3 * DAY }],
  watchedDaysAgo: 20,
};

/** A plain, healthy Ubuntu: any other saved Server, watched from the app. */
const GENERIC: Machine = {
  key: 'generic',
  os: UBUNTU,
  kernel: '6.8.0-49-generic',
  bootedDaysAgo: 7,
  cores: 2,
  memoryBytes: 4 * GiB,
  virtualization: 'kvm',
  disks: [disk('/', 50, 32, 7)],
  topProcesses: [
    { name: 'nginx', cpuPct: 0.6, memPct: 1.1 },
    { name: 'sshd', cpuPct: 0.1, memPct: 0.2 },
  ],
  base: {
    'cpu.busy': 3,
    'load.1': 0.06,
    'mem.used': 28,
    'swap.used': 0,
    'disk.used': 32,
    'disk.inodes': 7,
    'net.rx': 12_000,
    'net.tx': 9_000,
    procs: 96,
    'http.requests': 4,
    'http.5xx': 0,
  },
  interfaces: ['eth0'],
  devices: ['vda'],
  deployAccess: { privilege: 'sudo', adm: true, journal: true, appUser: false },
  services: (ago) => [
    service({
      id: 'nginx.service',
      kind: 'systemd',
      name: 'nginx',
      since: ago(7 * DAY),
      memoryBytes: 30 * MiB,
      logSourceIds: ['nginx-access', 'nginx-error'],
    }),
    service({ id: 'ssh.service', kind: 'systemd', name: 'ssh', since: ago(7 * DAY), memoryBytes: 6 * MiB }),
  ],
  sources: [
    source({
      id: 'nginx-access',
      kind: 'nginxAccess',
      label: 'nginx access',
      locator: '/var/log/nginx/access.log',
      needs: 'adm',
    }),
    source({
      id: 'nginx-error',
      kind: 'nginxError',
      label: 'nginx error',
      locator: '/var/log/nginx/error.log',
      needs: 'adm',
    }),
    source({
      id: 'journal',
      kind: 'journal',
      origin: 'journal',
      label: 'Journal',
      locator: 'systemd journal',
    }),
  ],
  groups: [],
  lines: [
    { sourceId: 'nginx-access', level: 2, message: 'GET / 200 · 6 ms', weight: 3 },
    {
      sourceId: 'journal',
      level: 2,
      message: 'systemd[1]: Starting apt-daily.service - Daily apt download activities...',
      weight: 1,
    },
  ],
  recent: [],
  updates: (ago) => ({
    family: 'apt',
    checkedAt: ago(0),
    listsUpdatedAt: ago(60),
    pending: [pending(ago, 'tzdata', '2024a-3ubuntu1.1', '2024b-0ubuntu0.24.04', 0, false)],
    held: [],
    removals: 0,
    kernel: {
      running: '6.8.0-49-generic',
      newestInstalled: '6.8.0-49-generic',
      pending: null,
      rebootRequired: false,
      rebootPackages: [],
      livepatch: null,
    },
    needsRestart: { checked: true, services: [] },
    unattended: { installed: true, enabled: true, lastRunAt: ago(10 * 60), lastOutcome: 'ok' },
    copyCommand: null,
  }),
  alerts: [],
  unreachable: [],
  watchedDaysAgo: 0,
};

/** The monitor scenarios' hosts, from the boards. */
export const MACHINE_HOSTS = { web1: '203.0.113.10', db1: '10.0.0.5', staging1: '203.0.113.24' } as const;

const BY_HOST: Readonly<Record<string, Machine>> = {
  [MACHINE_HOSTS.web1]: WEB_1,
  [MACHINE_HOSTS.db1]: DB_1,
  [MACHINE_HOSTS.staging1]: STAGING_1,
};

/** The fake machine at `host`: one of the boards' three, else a plain, healthy Ubuntu. */
export function machineAt(host: string): Machine {
  return BY_HOST[host] ?? GENERIC;
}
