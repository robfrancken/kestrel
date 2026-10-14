import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  CellValueSchema,
  ConfirmationRequiredSchema,
  ConnectionDraftSchema,
  FilterGroupSchema,
  PromptRequestSchema,
  ProjectSchema,
  PromptResponseSchema,
  SecretKeySchema,
  SessionKeySchema,
  contractMajor,
  type ConnectionDraft,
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

  it('the contract version is 2.2.0', () => {
    expect(CONTRACT_VERSION).toBe('2.2.0');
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
