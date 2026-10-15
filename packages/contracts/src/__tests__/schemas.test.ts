import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  CellValueSchema,
  ConfirmationRequiredSchema,
  ConnectionConfigSchema,
  ConnectionDraftSchema,
  ConnectionStateSchema,
  ENV_NAME_PATTERN,
  FilterGroupSchema,
  PRE_CONNECT_LIMITS,
  PreConnectCommandSchema,
  PromptRequestSchema,
  ProjectSchema,
  PromptResponseSchema,
  STARTUP_SQL_MAX_LENGTH,
  SECRET_NAME_PATTERN,
  SafetyOriginSchema,
  SecretKeySchema,
  SessionKeySchema,
  TestStepSchema,
  contractMajor,
  type ConnectionDraft,
  type PreConnectCommand,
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

  it('the contract version is 2.5.0', () => {
    expect(CONTRACT_VERSION).toBe('2.5.0');
    expect(contractMajor('2.3.4')).toBe(2);
    expect(contractMajor('banana')).toBeNull();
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
    for (const step of ['preConnect', 'startup'])
      expect(TestStepSchema.safeParse({ step, status: 'ok', durationMs: 3 }).success, step).toBe(true);
    expect(SafetyOriginSchema.safeParse('startup').success).toBe(true);
  });
});
