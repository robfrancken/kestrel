import { describe, expect, it } from 'vitest';

import {
  ALTER_COLUMN_PARTS,
  AppInfoSchema,
  CONTRACT_VERSION,
  CORE_EVENTS,
  CellValueSchema,
  ConfirmationRequiredSchema,
  ConnectionConfigSchema,
  ConnectionDraftSchema,
  ConnectionStateSchema,
  DetectedExternalSourceSchema,
  DriverCapabilitiesSchema,
  DriverInfoSchema,
  EXTERNAL_ID_PATTERN,
  ExternalIdSchema,
  ENV_NAME_PATTERN,
  FilterGroupSchema,
  MenuModelSchema,
  PRE_CONNECT_LIMITS,
  PreConnectCommandSchema,
  PromptRequestSchema,
  QueryProgressSchema,
  ResultInfoSchema,
  STRUCTURE_CHANGE_KINDS,
  STRUCTURE_OPERATION_KINDS,
  StructureOperationSchema,
  ProjectDetectionSchema,
  ProjectSchema,
  PromptResponseSchema,
  RESERVED_ENGINE_IDS,
  STARTUP_SQL_MAX_LENGTH,
  SECRET_NAME_PATTERN,
  SQL_FILE_INVALID_REASONS,
  SQL_FILE_MAX_BYTES,
  SQL_FILE_STAT_MAX,
  SafetyOriginSchema,
  SafetyReasonSchema,
  SecretKeySchema,
  SessionKeySchema,
  SqlFileEncodingSchema,
  SqlFileEolSchema,
  SqlFileExpectSchema,
  SqlFileInvalidDataSchema,
  SqlFileReadSchema,
  SqlFileStatSchema,
  SqlFileVersionSchema,
  SqlFileWriteResultSchema,
  TableChangeSchema,
  TestStepSchema,
  contractMajor,
  type ConnectionDraft,
  type DriverCapabilities,
  type DriverInfo,
  type PreConnectCommand,
  type SqlFileVersion,
} from '../index';

const draft: ConnectionDraft = {
  name: 'prod-eu',
  engine: 'postgres',
  groupId: null,
  color: '#2563eb',
  environment: 'production',
  safeMode: 'default',
  host: 'db.example.com',
  port: 5432,
  socketPath: null,
  database: 'shop',
  user: 'app',
  file: null,
  ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
  ssh: { hops: [{ alias: 'bastion', host: null, port: null, user: null, auth: 'auto', keyFile: null }] },
  options: {},
  secretPolicy: { dbPassword: 'ask' },
  secrets: { dbPassword: 'hunter2', 'sshPassphrase:0': null },
};

describe('schemas parse what the spec allows and reject the rest', () => {
  it('secret keys carry a hop index', () => {
    for (const key of ['dbPassword', 'sshPassword:0', 'sshPassphrase:4']) {
      expect(SecretKeySchema.safeParse(key).success, key).toBe(true);
    }
    for (const key of ['sshPassword:', 'sshPassword:x', 'apiKey']) {
      expect(SecretKeySchema.safeParse(key).success, key).toBe(false);
    }
  });

  it('session keys are browse or tab:<id>', () => {
    expect(SessionKeySchema.safeParse('browse').success).toBe(true);
    expect(SessionKeySchema.safeParse('tab:9f2c').success).toBe(true);
    expect(SessionKeySchema.safeParse('tab:').success).toBe(false);
    expect(SessionKeySchema.safeParse('meta').success).toBe(false); // internal keys are never exposed
  });

  it('cell values nest through arrays and keep exact numbers as text', () => {
    const value = {
      $t: 'array',
      v: [1, null, { $t: 'bigint', v: '9007199254740993' }, { $t: 'array', v: ['x'] }],
    };
    expect(CellValueSchema.parse(value)).toEqual(value);
    expect(CellValueSchema.safeParse({ $t: 'bigint', v: 42 }).success).toBe(false); // bigints travel as text
    expect(CellValueSchema.safeParse(undefined).success).toBe(false);
  });

  it('filter groups nest', () => {
    const group = {
      type: 'group',
      id: 'g1',
      enabled: true,
      op: 'and',
      items: [
        {
          type: 'condition',
          id: 'c1',
          enabled: true,
          column: 'status',
          operator: 'in',
          value: ['paid', 'sent'],
        },
        { type: 'group', id: 'g2', enabled: false, op: 'or', items: [] },
      ],
    };
    expect(FilterGroupSchema.parse(group)).toEqual(group);
  });

  it('a connection draft keeps write-only secrets and allows 1 to 5 SSH hops', () => {
    expect(ConnectionDraftSchema.parse(draft)).toEqual(draft);
    expect(ConnectionDraftSchema.safeParse({ ...draft, ssh: { hops: [] } }).success).toBe(false);
    expect(ConnectionDraftSchema.safeParse({ ...draft, color: 'blue' }).success).toBe(false);
  });

  it('a detected source is found only when it was found or is there but unavailable (ROB-130)', () => {
    const at = {
      source: 'sequelAce',
      path: '/Users/ada/Library/Containers/x/Favorites.plist',
      count: null,
    } as const;
    expect(DetectedExternalSourceSchema.parse({ ...at, status: 'chooseFile', found: false })).toEqual({
      ...at,
      status: 'chooseFile',
      found: false,
    });
    const unavailable = {
      ...at,
      status: 'unavailable',
      found: true,
      reason: "It didn't answer within 5 seconds",
    };
    expect(DetectedExternalSourceSchema.parse(unavailable)).toEqual(unavailable);
    expect(DetectedExternalSourceSchema.safeParse({ ...at, status: 'chooseFile', found: true }).success).toBe(
      false,
    );
    expect(DetectedExternalSourceSchema.safeParse({ ...at, status: 'found', found: false }).success).toBe(
      false,
    );
    expect(DetectedExternalSourceSchema.safeParse({ ...at, status: 'missing', found: false }).success).toBe(
      false,
    );
  });

  it('the contract version is 2.84.0', () => {
    expect(CONTRACT_VERSION).toBe('2.84.0');
    expect(contractMajor('2.3.4')).toBe(2);
    expect(contractMajor('banana')).toBeNull();
  });
});

describe('the menu model (spec 02 §10)', () => {
  const find = {
    type: 'command',
    commandId: 'query.find',
    label: 'Find',
    accelerator: 'CmdOrCtrl+F',
    enabled: true,
  };
  const model = (item: object) => ({ menus: [{ id: 'app.edit', label: 'Edit', items: [item] }] });

  it('keeps a command item’s registerAccelerator, which says the menu shows its key without taking it', () => {
    const parsed = MenuModelSchema.parse(model({ ...find, registerAccelerator: false }));
    expect(parsed.menus[0]?.items[0]).toEqual({ ...find, registerAccelerator: false });
    expect(MenuModelSchema.parse(model(find)).menus[0]?.items[0]).not.toHaveProperty('registerAccelerator');
    expect(MenuModelSchema.safeParse(model({ ...find, registerAccelerator: 'no' })).success).toBe(false);
  });
});

describe('prompts (spec 02 §2.12, suite integration design §3.5 and §4.3)', () => {
  const secret = {
    promptId: 'p1',
    kind: 'secret',
    secret: 'dbPassword',
    label: 'Password for app@db',
    canRemember: true,
  };

  it('still parses a secret prompt from before Servers, adding serverId: null', () => {
    expect(PromptRequestSchema.parse({ ...secret, connectionId: 'c1' })).toEqual({
      ...secret,
      connectionId: 'c1',
      serverId: null,
    });
    expect(PromptResponseSchema.parse({ kind: 'secret', value: 'pw', remember: true })).toEqual({
      kind: 'secret',
      value: 'pw',
      remember: true,
    });
  });

  it('asks for a Server secret with serverId and a Server secret key', () => {
    const request = { ...secret, connectionId: null, serverId: 's1', secret: 'hopPassword:0' };
    expect(PromptRequestSchema.parse(request)).toEqual(request);
  });

  it('rejects a secret prompt with both ids or neither', () => {
    expect(PromptRequestSchema.safeParse({ ...secret, connectionId: 'c1', serverId: 's1' }).success).toBe(
      false,
    );
    expect(PromptRequestSchema.safeParse({ ...secret, connectionId: null, serverId: null }).success).toBe(
      false,
    );
    expect(PromptRequestSchema.safeParse({ ...secret, connectionId: null }).success).toBe(false);
  });

  it('round-trips the confirm prompt and its answer', () => {
    const request = {
      promptId: 'p2',
      kind: 'confirm',
      applet: 'code',
      action: 'Run code',
      target: 'shop-prod',
      environment: { name: 'Production', tag: 'production' },
    };
    expect(PromptRequestSchema.parse(request)).toEqual(request);
    expect(
      PromptRequestSchema.safeParse({ ...request, environment: { name: 'P', tag: 'prod' } }).success,
    ).toBe(false);
    expect(PromptResponseSchema.parse({ kind: 'confirm', confirmed: true })).toEqual({
      kind: 'confirm',
      confirmed: true,
    });
  });
});

describe('the ladder on the confirm prompt (suite principles §4.4)', () => {
  const confirm = {
    promptId: 'p3',
    kind: 'confirm',
    applet: 'code',
    action: 'Run code',
    target: 'shop-prod',
    environment: { name: 'Production', tag: 'production' },
  };
  const typed = {
    ...confirm,
    riskClass: 'execute',
    rung: 'typed',
    rungSource: 'team',
    team: { projectName: 'shop', environmentKey: 'production' },
    summary: 'UPDATE orders …\n(3 rows)',
    typed: { expected: 'production' },
    preview: { summary: 'Dry run: 3 rows', registeredAt: '2026-10-14T10:00:00.000Z' },
  };

  it('still parses a confirm prompt and answer from before the ladder', () => {
    expect(PromptRequestSchema.parse(confirm)).toEqual(confirm);
    expect(PromptResponseSchema.parse({ kind: 'confirm', confirmed: true })).toEqual({
      kind: 'confirm',
      confirmed: true,
    });
  });

  it('round-trips a typed confirmation and its typed answer', () => {
    expect(PromptRequestSchema.parse(typed)).toEqual(typed);
    const answer = { kind: 'confirm', confirmed: true, typedText: 'production' };
    expect(PromptResponseSchema.parse(answer)).toEqual(answer);
    const plain = { ...confirm, riskClass: 'write', rung: 'confirm', rungSource: 'default' };
    expect(PromptRequestSchema.parse(plain)).toEqual(plain);
  });

  it('asks for typed text exactly when the rung is typed', () => {
    const noTyped: Partial<typeof typed> = { ...typed };
    delete noTyped.typed;
    expect(PromptRequestSchema.safeParse(noTyped).success).toBe(false);
    const noRung: Partial<typeof typed> = { ...typed };
    delete noRung.rung;
    expect(PromptRequestSchema.safeParse(noRung).success).toBe(false);
    expect(PromptRequestSchema.safeParse({ ...typed, rung: 'confirm' }).success).toBe(false);
  });

  it('rejects other rungs, classes and sources, and a summary over 4,000 characters', () => {
    for (const patch of [
      { rung: 'preview' },
      { rung: 'block' },
      { riskClass: 'delete' },
      { rungSource: 'boss' },
      { summary: 'x'.repeat(4001) },
      { typed: { expected: '' } },
    ])
      expect(PromptRequestSchema.safeParse({ ...typed, ...patch }).success, JSON.stringify(patch)).toBe(
        false,
      );
  });
});

describe('team floors on confirmations and Project.fileName (suite principles §4.3, §5.2)', () => {
  const confirmation = {
    status: 'needsConfirmation',
    token: 't1',
    level: 'confirmWrites',
    environment: 'production',
    connectionName: 'shop-prod',
    statements: [],
    requireTypedName: false,
  };

  it('parses a confirmation with and without a team floor', () => {
    expect(ConfirmationRequiredSchema.parse(confirmation)).toEqual(confirmation);
    const floored = {
      ...confirmation,
      teamFloor: { projectName: 'shop', environmentKey: 'production', rung: 'typed' },
    };
    expect(ConfirmationRequiredSchema.parse(floored)).toEqual(floored);
    expect(
      ConfirmationRequiredSchema.safeParse({ ...floored, teamFloor: { ...floored.teamFloor, rung: 'x' } })
        .success,
    ).toBe(false);
  });

  it("parses a Project without fileName, with null and with the project file's name", () => {
    const project = {
      id: 'p1',
      name: 'Shop',
      rootPath: '/code/shop',
      color: null,
      environments: [],
      detected: {
        laravel: false,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      missing: false,
      fileState: 'absent',
      fileError: null,
    };
    expect(ProjectSchema.parse(project)).toEqual(project);
    expect(ProjectSchema.parse({ ...project, fileName: null })).toEqual({ ...project, fileName: null });
    expect(ProjectSchema.parse({ ...project, fileName: 'shop' })).toEqual({ ...project, fileName: 'shop' });
  });

  // 2.83.0 (hunt 7, call 9): whether the folder holds a PHP app as {applet.sites} detects one; optional, as a core
  // before 2.83.0 leaves it out.
  it('parses the PHP fact of a Project folder, and a core that leaves it out', () => {
    const facts = {
      laravel: false,
      phpConstraint: null,
      nodeEngines: null,
      gitRemote: null,
      defaultBranch: null,
      envDatabase: null,
    };
    expect(ProjectDetectionSchema.parse({ ...facts, php: true })).toEqual({ ...facts, php: true });
    expect(ProjectDetectionSchema.parse(facts)).toEqual(facts);
    expect(ProjectDetectionSchema.safeParse({ ...facts, php: 'yes' }).success).toBe(false);
  });
});

describe('startup SQL and the pre-connect command (database 1.x §7.2)', () => {
  const command: PreConnectCommand = {
    command: '/opt/homebrew/bin/aws',
    args: [
      'rds',
      'generate-db-auth-token',
      '--hostname',
      '{host}',
      '--port={port}',
      'a "quoted" & piped | arg',
    ],
    env: { AWS_PROFILE: 'prod', VAULT_ADDR: 'https://vault.internal:8200' },
    cwd: null,
    output: 'password',
    timeoutSeconds: 30,
  };
  const { secrets: _secrets, ...fields } = draft;
  void _secrets;
  const config = {
    ...fields,
    id: 'c1',
    order: 0,
    storedSecrets: [],
    createdAt: '2026-10-14T10:00:00.000Z',
    updatedAt: '2026-10-14T10:00:00.000Z',
    lastUsedAt: null,
  };
  const refused = (patch: Partial<Record<keyof PreConnectCommand, unknown>>): boolean =>
    !PreConnectCommandSchema.safeParse({ ...command, ...patch }).success;

  it('still parses a stored connection without either field, adding nothing', () => {
    const parsed = ConnectionConfigSchema.parse(config);
    expect(parsed).toEqual(config);
    expect('startupSql' in parsed || 'preConnect' in parsed).toBe(false);
  });

  it('round-trips both fields on a draft and a stored connection, and null for none', () => {
    const withHooks = {
      ...draft,
      startupSql: "SET search_path = app, public;\nSET statement_timeout = '30s';",
      preConnect: command,
    };
    expect(ConnectionDraftSchema.parse(withHooks)).toEqual(withHooks);
    expect(ConnectionConfigSchema.parse({ ...config, startupSql: null, preConnect: null })).toEqual({
      ...config,
      startupSql: null,
      preConnect: null,
    });
    for (const output of ['credentials', 'none'] as const)
      expect(PreConnectCommandSchema.parse({ ...command, output, cwd: '/Users/me' })).toEqual({
        ...command,
        output,
        cwd: '/Users/me',
      });
  });

  it('defaults the timeout to 30 seconds and bounds it to 1–300 whole seconds', () => {
    const { timeoutSeconds: _omitted, ...withoutTimeout } = command;
    void _omitted;
    expect(PreConnectCommandSchema.parse(withoutTimeout).timeoutSeconds).toBe(
      PRE_CONNECT_LIMITS.timeoutDefault,
    );
    expect(PreConnectCommandSchema.parse({ ...command, timeoutSeconds: 1 }).timeoutSeconds).toBe(1);
    expect(PreConnectCommandSchema.parse({ ...command, timeoutSeconds: 300 }).timeoutSeconds).toBe(300);
    for (const timeoutSeconds of [0, 301, 1.5])
      expect(refused({ timeoutSeconds }), String(timeoutSeconds)).toBe(true);
  });

  it('caps the command, its arguments and its folder', () => {
    expect(refused({ command: '' })).toBe(true);
    expect(refused({ command: 'a'.repeat(1_025) })).toBe(true);
    expect(refused({ command: 'a'.repeat(1_024) })).toBe(false);
    expect(refused({ command: 'aws\u0000rm' })).toBe(true);
    expect(refused({ command: 'aws\nrm' })).toBe(true);
    expect(refused({ command: 'aws\rrm' })).toBe(true);
    expect(refused({ args: Array.from({ length: 64 }, () => 'x') })).toBe(false);
    expect(refused({ args: Array.from({ length: 65 }, () => 'x') })).toBe(true);
    expect(refused({ args: ['x'.repeat(4_096)] })).toBe(false);
    expect(refused({ args: ['x'.repeat(4_097)] })).toBe(true);
    expect(refused({ args: ['--a\u0000b'] })).toBe(true);
    expect(refused({ args: ['line one\nline two', ''] })).toBe(false); // an argument may hold a line break
    expect(refused({ cwd: '/tmp/\u0000x' })).toBe(true);
    expect(refused({ cwd: '/' + 'a'.repeat(PRE_CONNECT_LIMITS.cwd) })).toBe(true);
    expect(refused({ output: 'stdout' })).toBe(true);
  });

  it('allows up to 32 environment variables with plain names and no secret-looking ones', () => {
    const vars = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`VAR_${i}`, 'x']));
    expect(refused({ env: vars(32) })).toBe(false);
    expect(refused({ env: vars(33) })).toBe(true);
    for (const name of ['AWS_PROFILE', 'KUBECONFIG', '_X', 'a'.repeat(128)])
      expect(refused({ env: { [name]: 'x' } }), name).toBe(false);
    for (const name of [
      '1BAD',
      'BAD-NAME',
      'A B',
      '',
      'a'.repeat(129),
      'AWS_SESSION_TOKEN',
      'DB_PASSWORD',
      'PGPASSFILE',
      'client_secret',
      'GH_PRIVATE_KEY',
      'AZURE_CREDENTIALS',
    ])
      expect(refused({ env: { [name]: 'x' } }), name).toBe(true);
    expect(refused({ env: { AWS_PROFILE: 'x'.repeat(4_096) } })).toBe(false);
    expect(refused({ env: { AWS_PROFILE: 'x'.repeat(4_097) } })).toBe(true);
    expect(refused({ env: { AWS_PROFILE: 'pro\u0000d' } })).toBe(true);
  });

  it('shares the name patterns the form and the core logger use', () => {
    expect(ENV_NAME_PATTERN.test('VAULT_ADDR')).toBe(true);
    expect(ENV_NAME_PATTERN.test('9LIVES')).toBe(false);
    for (const name of [
      'password',
      'passphrase',
      'dbPass',
      'apiSecret',
      'token',
      'private_key',
      'privateKey',
      'ciphertext',
      'plaintext',
      'credential',
    ])
      expect(SECRET_NAME_PATTERN.test(name), name).toBe(true);
    for (const name of ['AWS_PROFILE', 'VAULT_ADDR', 'KUBECONFIG', 'host'])
      expect(SECRET_NAME_PATTERN.test(name), name).toBe(false);
  });

  it('caps startup SQL at 10,000 characters', () => {
    expect(STARTUP_SQL_MAX_LENGTH).toBe(10_000);
    expect(ConnectionDraftSchema.safeParse({ ...draft, startupSql: 'x'.repeat(10_000) }).success).toBe(true);
    expect(ConnectionDraftSchema.safeParse({ ...draft, startupSql: 'x'.repeat(10_001) }).success).toBe(false);
    expect(ConnectionConfigSchema.safeParse({ ...config, startupSql: 'x'.repeat(10_001) }).success).toBe(
      false,
    );
  });

  it('adds the preConnecting state, the preConnect and startup test steps and the startup origin', () => {
    expect(ConnectionStateSchema.safeParse('preConnecting').success).toBe(true);
    // WP 5.19: a cloud tunnel's start and a sign-in token's minting, before `connecting`.
    for (const state of ['tunnelConnecting', 'signingIn'])
      expect(ConnectionStateSchema.safeParse(state).success, state).toBe(true);
    for (const step of ['preConnect', 'startup'])
      expect(TestStepSchema.safeParse({ step, status: 'ok', durationMs: 3 }).success, step).toBe(true);
    expect(SafetyOriginSchema.safeParse('startup').success).toBe(true);
  });
});

describe('SQL files on disk (database 1.x §6.2)', () => {
  const version: SqlFileVersion = {
    hash: 'a'.repeat(64),
    size: 1_204,
    modifiedAt: '2026-10-14T10:00:00.000Z',
  };

  it('reads a file with its encoding, line endings and version', () => {
    const read = {
      path: '/Users/me/queries/orders.sql',
      text: 'select 1;\n',
      encoding: 'utf8bom',
      eol: 'crlf',
      ...version,
    };
    expect(SqlFileReadSchema.parse(read)).toEqual(read);
    for (const encoding of ['utf8', 'utf8bom', 'utf16le', 'utf16be'])
      expect(SqlFileEncodingSchema.safeParse(encoding).success, encoding).toBe(true);
    for (const encoding of ['latin1', 'utf-8', 'ascii'])
      expect(SqlFileEncodingSchema.safeParse(encoding).success, encoding).toBe(false);
    expect(SqlFileEolSchema.options).toEqual(['lf', 'crlf']);
    expect(SqlFileEolSchema.safeParse('cr').success).toBe(false);
    expect(SqlFileReadSchema.safeParse({ ...read, encoding: 'latin1' }).success).toBe(false);
  });

  it('versions a file by the SHA-256 of its bytes, its size and its modification time', () => {
    expect(SqlFileVersionSchema.parse(version)).toEqual(version);
    for (const hash of ['', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)])
      expect(SqlFileVersionSchema.safeParse({ ...version, hash }).success, hash).toBe(false);
    expect(SqlFileVersionSchema.safeParse({ ...version, size: -1 }).success).toBe(false);
    expect(SqlFileVersionSchema.safeParse({ ...version, size: 1.5 }).success).toBe(false);
  });

  it('writes over a known version, only a new file, or anything', () => {
    for (const value of [{ hash: version.hash }, 'new', 'any'])
      expect(SqlFileExpectSchema.safeParse(value).success, JSON.stringify(value)).toBe(true);
    for (const value of ['maybe', { hash: 'x' }, {}, null])
      expect(SqlFileExpectSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });

  it('answers a write with written, changed (or gone) and exists', () => {
    for (const result of [
      { status: 'written', ...version },
      { status: 'changed', current: version },
      { status: 'changed', current: null },
      { status: 'exists', current: version },
    ])
      expect(SqlFileWriteResultSchema.parse(result), result.status).toEqual(result);
    expect(SqlFileWriteResultSchema.safeParse({ status: 'exists', current: null }).success).toBe(false);
    expect(SqlFileWriteResultSchema.safeParse({ status: 'written' }).success).toBe(false);
    expect(SqlFileWriteResultSchema.safeParse({ status: 'skipped', ...version }).success).toBe(false);
  });

  it('stats files that exist and files that are gone', () => {
    const there = { path: '/Users/me/queries/orders.sql', exists: true, ...version };
    const gone = { path: '/Users/me/queries/old.sql', exists: false };
    expect(SqlFileStatSchema.parse(there)).toEqual(there);
    expect(SqlFileStatSchema.parse(gone)).toEqual(gone);
    expect(SqlFileStatSchema.safeParse({ path: gone.path, exists: true }).success).toBe(false);
  });

  it('caps files at 5 MB and a stat call at 100 paths, and names the reasons a file is refused', () => {
    expect(SQL_FILE_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(SQL_FILE_STAT_MAX).toBe(100);
    expect(SQL_FILE_INVALID_REASONS).toEqual([
      'notAFile',
      'tooLarge',
      'binary',
      'encoding',
      'appData',
      'notChosen',
    ]);
    for (const reason of SQL_FILE_INVALID_REASONS)
      expect(SqlFileInvalidDataSchema.safeParse({ reason }).success, reason).toBe(true);
    expect(SqlFileInvalidDataSchema.safeParse({ reason: 'tooBig' }).success).toBe(false);
  });
});

describe('app.info (spec 02 §5.1, database 1.x §6.1)', () => {
  it("names the user's home folder, so paths can show it as ~", () => {
    const info = {
      appVersion: '1.0.0',
      contractVersion: CONTRACT_VERSION,
      platform: 'darwin',
      arch: 'arm64',
      dataDir: '/Users/me/Library/Application Support/suite',
      homeDir: '/Users/me',
      secretStorage: { available: true, backend: 'keychain', weak: false },
    };
    expect(AppInfoSchema.parse(info)).toEqual(info);
    const { homeDir: _homeDir, ...withoutHome } = info;
    void _homeDir;
    expect(AppInfoSchema.safeParse(withoutHome).success).toBe(false);
  });
});

// WP 5.6 (PGC-5): engines without savepoints (Amazon Redshift), and batches a dialect reads two ways.
describe('Postgres-compatible engines (WP 5.6)', () => {
  const v1: DriverCapabilities = {
    schemas: true,
    multipleDatabases: true,
    databaseSwitchInSession: false,
    transactionalDdl: false,
    returning: 'none',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: ['table'],
    backup: null,
    identifierMaxLength: 127,
  };

  it('declares an engine without savepoints, and a driver that says nothing has them', () => {
    expect(DriverCapabilitiesSchema.parse(v1)).toEqual(v1);
    expect(DriverCapabilitiesSchema.parse(v1).savepoints).toBeUndefined();
    expect(DriverCapabilitiesSchema.parse({ ...v1, savepoints: false }).savepoints).toBe(false);
    expect(DriverCapabilitiesSchema.safeParse({ ...v1, savepoints: 'no' }).success).toBe(false);
  });

  it('gives ambiguousSql as a reason', () => {
    expect(SafetyReasonSchema.parse('ambiguousSql')).toBe('ambiguousSql');
  });
});

// WP 5.5 (2.46.0, 02 §5.aw): engines without transactions or row edits, structure editing limited to what the engine
// can change, and the server's progress while a statement runs (ClickHouse).
describe('ClickHouse capabilities and progress (WP 5.5)', () => {
  const v1: DriverCapabilities = {
    schemas: false,
    multipleDatabases: true,
    databaseSwitchInSession: true,
    transactionalDdl: false,
    returning: 'none',
    cancel: true,
    explain: true,
    columnReorder: true,
    objectKinds: ['database', 'table', 'view', 'materializedView'],
    backup: null,
    identifierMaxLength: 255,
  };

  it('declares no transactions, no row edits and the structure changes an engine takes', () => {
    const clickhouse = {
      ...v1,
      transactions: false,
      rowEdits: false,
      structureChanges: ['addColumn', 'alterColumn', 'dropColumn', 'renameColumn', 'setComment'],
      structureOperations: [
        'createTable',
        'alterTable',
        'dropObject',
        'truncateTable',
        'renameObject',
        'createDatabase',
      ],
      alterColumnParts: ['comment'],
    } satisfies DriverCapabilities;
    expect(DriverCapabilitiesSchema.parse(clickhouse)).toEqual(clickhouse);
    expect(
      DriverCapabilitiesSchema.parse({ ...v1, structureChanges: ['addColumn'] }).structureChanges,
    ).toEqual(['addColumn']);
    expect(
      DriverCapabilitiesSchema.parse({ ...v1, structureOperations: ['createTable'] }).structureOperations,
    ).toEqual(['createTable']);
  });

  it('refuses kinds and parts that do not exist', () => {
    expect(DriverCapabilitiesSchema.safeParse({ ...v1, structureChanges: ['nope'] }).success).toBe(false);
    expect(DriverCapabilitiesSchema.safeParse({ ...v1, structureOperations: ['dropTable'] }).success).toBe(
      false,
    );
    expect(DriverCapabilitiesSchema.safeParse({ ...v1, alterColumnParts: ['name'] }).success).toBe(false);
    expect(DriverCapabilitiesSchema.safeParse({ ...v1, transactions: 'no' }).success).toBe(false);
    expect(DriverCapabilitiesSchema.safeParse({ ...v1, rowEdits: 0 }).success).toBe(false);
  });

  it('reads a driver that says nothing as one that has everything', () => {
    const parsed = DriverCapabilitiesSchema.parse(v1);
    expect(parsed).toEqual(v1);
    for (const key of [
      'transactions',
      'rowEdits',
      'structureChanges',
      'structureOperations',
      'alterColumnParts',
    ])
      expect(parsed).not.toHaveProperty(key);
  });

  it('lists every structure change and operation kind, as their schemas do', () => {
    expect([...STRUCTURE_CHANGE_KINDS].sort()).toEqual(
      TableChangeSchema.options.map((option) => option.shape.kind.value).sort(),
    );
    expect([...STRUCTURE_OPERATION_KINDS].sort()).toEqual(
      StructureOperationSchema.options.map((option) => option.shape.kind.value).sort(),
    );
    expect(ALTER_COLUMN_PARTS).toEqual(['type', 'nullable', 'default', 'comment']);
  });

  it('gives asyncMutations as why a result is not editable', () => {
    const info = {
      resultId: 'r1',
      runId: null,
      statementIndex: null,
      columns: [],
      rowCount: 0,
      complete: true,
      truncated: false,
      editable: null,
      notEditableReason: 'asyncMutations',
    };
    expect(ResultInfoSchema.parse(info).notEditableReason).toBe('asyncMutations');
  });

  it('carries the server’s progress while a statement runs', () => {
    const payload = CORE_EVENTS['query.statementProgress'].payload;
    const progress = { readRows: 1, readBytes: 8, totalRows: null, elapsedMs: 5 };
    expect(payload.parse({ runId: 'run-1', index: 0, progress })).toEqual({
      runId: 'run-1',
      index: 0,
      progress,
    });
    expect(QueryProgressSchema.parse({ ...progress, totalRows: 1000 }).totalRows).toBe(1000);
    expect(
      payload.safeParse({ runId: 'run-1', index: 0, progress: { ...progress, readRows: -1 } }).success,
    ).toBe(false);
    expect(QueryProgressSchema.safeParse({ ...progress, elapsedMs: 1.5 }).success).toBe(false);
  });
});

// WP 5.1 (2.44.0, 02 §5.au): drivers from outside {brand}, with their source and why one can't be used.
describe('external drivers (WP 5.1)', () => {
  const info: DriverInfo = {
    engine: 'csv',
    displayName: 'CSV files',
    icon: 'csv',
    defaultPort: null,
    fields: [{ key: 'file', label: 'Folder', kind: 'file', required: true, group: 'main' }],
    capabilities: {
      schemas: false,
      multipleDatabases: false,
      databaseSwitchInSession: false,
      transactionalDdl: false,
      returning: 'none',
      cancel: true,
      explain: false,
      columnReorder: false,
      objectKinds: ['table'],
      backup: null,
      identifierMaxLength: 128,
    },
    urlSchemes: [],
    fileExtensions: ['csv'],
  };

  it('reserves the built-in and planned engine ids', () => {
    expect(RESERVED_ENGINE_IDS).toHaveLength(10);
    expect(RESERVED_ENGINE_IDS).toContain('postgres');
    expect(RESERVED_ENGINE_IDS).toContain('libsql');
  });

  it('takes an external id only when it is lower case, 2 to 32 characters and not reserved', () => {
    for (const id of ['postgres', 'Pg', 'a', '-x'])
      expect(ExternalIdSchema.safeParse(id).success, id).toBe(false);
    expect(ExternalIdSchema.parse('csv-files')).toBe('csv-files');
    expect(EXTERNAL_ID_PATTERN.test('x'.repeat(33))).toBe(false);
  });

  it('describes an external driver and why it is unavailable, and still takes a built-in one', () => {
    const external = {
      ...info,
      external: { driverId: 'csv-files', version: '0.1.0' },
      unavailable: { reason: 'protocol', message: 'This driver speaks protocol 2.0.' },
    };
    expect(DriverInfoSchema.parse(external)).toEqual(external);
    expect(DriverInfoSchema.parse(info)).toEqual(info);
    // WP 5.2 (2.48.0): no install record (or a revoked key), and a release the registry withdrew.
    for (const reason of ['untrusted', 'revoked'])
      expect(
        DriverInfoSchema.safeParse({ ...external, unavailable: { reason, message: 'x' } }).success,
        reason,
      ).toBe(true);
    expect(
      DriverInfoSchema.safeParse({ ...external, unavailable: { reason: 'disabled', message: 'x' } }).success,
    ).toBe(false);
  });
});
