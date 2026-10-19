import { withBrand } from '@suite/brand';
import type {
  ConnectionConfig,
  ConnectionDraft,
  ConnectionGroup,
  ExternalSource,
  ExternalSourceStatus,
  ImportCandidate,
  KnownHost,
  SshConfigHost,
} from '@suite/contracts';

// The connections a fresh mock starts with (WP 0.2 item 7): one per engine and environment, in two groups.

const AT = '2026-09-01T09:00:00.000Z';

export const GROUP_IDS = {
  shop: '0191f0a0-0000-7000-8000-00000000a001',
  local: '0191f0a0-0000-7000-8000-00000000a002',
};

export const CONNECTION_IDS = {
  prodEu: '0191f0a0-0000-7000-8000-000000000001',
  stagingShop: '0191f0a0-0000-7000-8000-000000000002',
  devMaria: '0191f0a0-0000-7000-8000-000000000003',
  localSqlite: '0191f0a0-0000-7000-8000-000000000004',
};

export const FIXTURE_GROUPS: ConnectionGroup[] = [
  { id: GROUP_IDS.shop, name: 'Shop', parentId: null, order: 0, collapsed: false },
  { id: GROUP_IDS.local, name: 'Local', parentId: null, order: 1, collapsed: false },
];

const base = {
  color: null,
  safeMode: 'default' as const,
  socketPath: null,
  file: null,
  ssh: null,
  options: {},
  secretPolicy: {},
  createdAt: AT,
  updatedAt: AT,
  lastUsedAt: null,
};
const noTls = { mode: 'disable' as const, caFile: null, certFile: null, keyFile: null };

export const FIXTURE_CONNECTIONS: ConnectionConfig[] = [
  {
    ...base,
    id: CONNECTION_IDS.prodEu,
    name: 'prod-eu',
    engine: 'postgres',
    groupId: GROUP_IDS.shop,
    order: 0,
    environment: 'production',
    host: 'db-eu-private.internal',
    port: 5432,
    database: 'shop',
    user: 'shop_ro',
    ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
    ssh: {
      hops: [
        { alias: 'bastion-eu', host: null, port: null, user: null, auth: 'agent', keyFile: null },
        {
          alias: null,
          host: 'jump-2.eu.internal',
          port: 22,
          user: 'deploy',
          auth: 'key',
          keyFile: '~/.ssh/id_ed25519',
        },
      ],
    },
    storedSecrets: ['dbPassword'],
    lastUsedAt: '2026-09-29T16:20:00.000Z',
  },
  {
    ...base,
    id: CONNECTION_IDS.stagingShop,
    name: 'staging-shop',
    engine: 'mysql',
    groupId: GROUP_IDS.shop,
    order: 1,
    environment: 'staging',
    host: 'staging-db.example.com',
    port: 3306,
    database: 'shop',
    user: 'shop_app',
    ssl: { mode: 'verify-full', caFile: '~/certs/staging-ca.pem', certFile: null, keyFile: null },
    options: { charset: 'utf8mb4' },
    storedSecrets: ['dbPassword'],
  },
  {
    ...base,
    id: CONNECTION_IDS.devMaria,
    name: 'dev-maria',
    engine: 'mariadb',
    groupId: GROUP_IDS.local,
    order: 0,
    environment: 'development',
    host: 'localhost',
    port: 3306,
    database: 'shop_dev',
    user: 'root',
    ssl: noTls,
    secretPolicy: { dbPassword: 'ask' },
    storedSecrets: [],
  },
  {
    ...base,
    id: CONNECTION_IDS.localSqlite,
    name: 'local.sqlite',
    engine: 'sqlite',
    groupId: GROUP_IDS.local,
    order: 1,
    environment: 'local',
    host: null,
    port: null,
    database: null,
    user: null,
    file: '~/Projects/shop/local.sqlite',
    ssl: noTls,
    storedSecrets: [],
  },
];

/** Hosts in the user's ~/.ssh/config. */
export const FIXTURE_SSH_HOSTS: SshConfigHost[] = [
  {
    alias: 'bastion-eu',
    hostName: 'bastion.eu.example.com',
    user: 'deploy',
    port: 22,
    proxyJump: null,
    identityFiles: ['~/.ssh/id_ed25519'],
  },
  {
    alias: 'db-eu',
    hostName: 'db-eu-private.internal',
    user: 'deploy',
    port: 22,
    proxyJump: 'bastion-eu',
    identityFiles: ['~/.ssh/id_ed25519'],
  },
];

/** Known hosts. The first prod-eu hop isn't here, so opening prod-eu asks about its host key. */
export const FIXTURE_KNOWN_HOSTS: KnownHost[] = [
  {
    id: '0191f0a0-0000-7000-8000-00000000b001',
    host: 'jump-2.eu.internal',
    port: 22,
    keyType: 'ssh-ed25519',
    fingerprintSha256: 'SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM',
    addedAt: '2026-05-01T08:00:00.000Z',
    source: 'openssh',
  },
  {
    id: '0191f0a0-0000-7000-8000-00000000b002',
    host: 'old-bastion.example.com',
    port: 2222,
    keyType: 'ssh-rsa',
    fingerprintSha256: 'SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8',
    addedAt: '2026-03-12T10:30:00.000Z',
    source: 'suite',
  },
];

/** What prod-eu's first hop presents. */
export const PROD_EU_HOST_KEY = {
  host: 'bastion.eu.example.com',
  port: 22,
  keyType: 'ssh-ed25519',
  fingerprintSha256: 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU',
};

const draft = (
  name: string,
  engine: string,
  host: string,
  port: number,
  database: string,
): ConnectionDraft => ({
  ...base,
  name,
  engine,
  groupId: null,
  environment: 'development',
  host,
  port,
  database,
  user: 'admin',
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
});

/** In the errors scenario Beekeeper Studio's file doesn't answer, as one on a hung disk wouldn't (ROB-130). */
export const FIXTURE_EXTERNAL_UNAVAILABLE: { source: ExternalSource; reason: string } = {
  source: 'beekeeper',
  reason: "app.db didn't answer within 5 seconds",
};

/**
 * Connections other apps hold (WP 2.8), by source, with what detection reports of each (ROB-130). Sequel Ace keeps
 * its favorites where macOS asks first, so it is read only from a chosen file; `path` is where it usually is.
 */
export const FIXTURE_EXTERNAL: Record<
  ExternalSource,
  { status: ExternalSourceStatus; path: string | null; candidates: ImportCandidate[] }
> = {
  tableplus: {
    status: 'found',
    path: '~/Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist',
    candidates: [
      {
        key: 'tp-1',
        name: 'Analytics (TablePlus)',
        engine: 'postgres',
        draft: draft('Analytics', 'postgres', 'analytics.example.com', 5432, 'events'),
        warnings: [],
        secretsIncluded: false,
        supported: true,
      },
      {
        key: 'tp-2',
        name: 'Legacy MySQL',
        engine: 'mysql',
        draft: draft('Legacy MySQL', 'mysql', 'legacy.example.com', 3306, 'legacy'),
        warnings: ['TablePlus keeps this password in the macOS keychain; enter it again after importing.'],
        secretsIncluded: false,
        supported: true,
      },
      {
        key: 'tp-3',
        name: 'Cache (Redis)',
        engine: 'redis',
        draft: draft('Cache', 'redis', 'cache.example.com', 6379, '0'),
        warnings: [withBrand('Redis is not supported by {brand} 1.0.')],
        secretsIncluded: false,
        supported: false,
      },
    ],
  },
  dbeaver: { status: 'notFound', path: null, candidates: [] },
  beekeeper: {
    status: 'found',
    path: '~/.config/beekeeper-studio/app.db',
    candidates: [
      {
        key: 'bk-1',
        name: 'Reporting replica',
        engine: 'postgres',
        draft: draft('Reporting replica', 'postgres', 'replica.example.com', 5432, 'reporting'),
        warnings: [],
        secretsIncluded: false,
        supported: true,
      },
    ],
  },
  sequelAce: {
    status: 'chooseFile',
    path: '~/Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist',
    candidates: [
      {
        key: 'sa-1',
        name: 'Shop (Sequel Ace)',
        engine: 'mysql',
        draft: draft('Shop', 'mysql', 'shop.example.com', 3306, 'shop'),
        warnings: ['Sequel Ace keeps this password in the macOS keychain; enter it again after importing.'],
        secretsIncluded: false,
        supported: true,
      },
    ],
  },
};
