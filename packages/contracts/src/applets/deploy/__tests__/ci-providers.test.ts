import { describe, expect, it } from 'vitest';

import {
  DEPLOY_CI_JUMPS_MAX,
  DEPLOY_METHODS,
  DEPLOY_SERVERS_MAX,
  DeployCiPlanSchema,
  DeployCiStatusSchema,
  DeployCiWorkflowPathSchema,
  SshCiJumpKeyLineSchema,
} from '#contracts/index';

// 2.69.0 (brief 2026-11-14, B3): push-to-deploy from GitLab CI, to several Servers, and through jump hosts.

const ed25519 = `AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)}`;
const serverLine = `command="/home/deploy/.suite/ci/deploy-production.sh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty,no-user-rc ssh-ed25519 ${ed25519} suite-ci-production`;
const jumpLine = `restrict,port-forwarding,permitopen="10.0.0.5:22",command="/bin/false" ssh-ed25519 ${ed25519} suite-cijump-production`;

const status = {
  projectId: 'p1',
  environmentKey: 'production',
  serverId: 's1',
  state: 'none',
  fingerprint: null,
  keyPlace: null,
  workflow: {
    path: '.github/workflows/suite-deploy-production.yml',
    state: 'absent',
    text: 'on: push\n',
    hash: 'b'.repeat(64),
  },
  ciVariable: 'SUITE_DEPLOY_KEY',
  problems: [],
};

const plan = {
  planId: 'ci_1',
  projectId: 'p1',
  environmentKey: 'production',
  serverId: 's1',
  action: 'install',
  script: '#!/usr/bin/env bash\n',
  keyLine: serverLine,
  fingerprint: `SHA256:${'a'.repeat(43)}`,
  keyPlace: 'home',
  workflow: { path: '.gitlab/ci/suite-deploy-production.yml', text: 'deploy:\n', hash: 'b'.repeat(64) },
  riskClass: 'deploy',
  rung: { rung: 'confirm', source: 'default', team: null },
  warnings: [],
  hash: 'a'.repeat(64),
  createdAt: '2026-11-14T10:00:00.000Z',
  expiresAt: '2026-11-14T10:10:00.000Z',
};

const server = (serverId: string, migrate: boolean) => ({
  serverId,
  script: '#!/usr/bin/env bash\n',
  keyLine: serverLine,
  keyPlace: 'home',
  migrate,
});
const jump = { host: 'bastion.example.com', port: 22, user: 'jump', keyLine: jumpLine, keyPlace: 'jump' };

describe('push-to-deploy from GitLab CI (2.69.0)', () => {
  it('writes a workflow under .github/workflows or .gitlab/ci only, never .gitlab-ci.yml itself', () => {
    for (const path of [
      '.github/workflows/suite-deploy-production.yml',
      '.gitlab/ci/suite-deploy-production.yml',
    ])
      expect(DeployCiWorkflowPathSchema.safeParse(path).success, path).toBe(true);
    for (const path of [
      '.gitlab-ci.yml',
      '.gitlab/ci/../../.gitlab-ci.yml',
      '.gitlab/suite-deploy-production.yml',
      '.gitlab/ci/sub/suite-deploy-production.yml',
      '.gitlab/ci/suite-deploy-production.yaml',
    ])
      expect(DeployCiWorkflowPathSchema.safeParse(path).success, path).toBe(false);
  });

  it('takes the provider on status, plan and writeWorkflow, GitHub when left out', () => {
    const on = { projectId: 'p1', environmentKey: 'production' };
    for (const name of ['deploy.ci.status', 'deploy.ci.plan', 'deploy.ci.writeWorkflow'] as const) {
      const params = DEPLOY_METHODS[name].params;
      const call = { ...on, action: 'install', hash: 'b'.repeat(64) };
      expect(params.safeParse(call).success, name).toBe(true);
      expect(params.safeParse({ ...call, provider: 'gitlab' }).success, name).toBe(true);
      expect(params.safeParse({ ...call, provider: 'bitbucket' }).success, name).toBe(false);
    }
  });

  it('reads a status or plan from a core before 2.69.0 as GitHub, with no Server or jump host list', () => {
    expect(DeployCiStatusSchema.parse(status)).toMatchObject({ provider: 'github', servers: [], jumps: [] });
    const old = {
      ...plan,
      workflow: { ...plan.workflow, path: '.github/workflows/suite-deploy-production.yml' },
    };
    expect(DeployCiPlanSchema.parse(old)).toMatchObject({ provider: 'github', servers: [], jumps: [] });
  });
});

describe('push-to-deploy to several Servers (2.69.0)', () => {
  it('plans every Server, the migrate one first, beside the fields that repeat it', () => {
    const several = {
      ...plan,
      provider: 'gitlab',
      servers: [server('s1', true), server('s2', false)],
      jumps: [],
    };
    expect(DeployCiPlanSchema.safeParse(several).success).toBe(true);
    const many = Array.from({ length: DEPLOY_SERVERS_MAX + 1 }, (_, i) => server(`s${i}`, i === 0));
    expect(DeployCiPlanSchema.safeParse({ ...several, servers: many }).success).toBe(false);
    expect(
      DeployCiPlanSchema.safeParse({ ...several, servers: [{ ...server('s1', true), keyLine: jumpLine }] })
        .success,
    ).toBe(false);
  });

  it('reports each Server’s and each jump host login’s state', () => {
    const several = {
      ...status,
      provider: 'gitlab',
      workflow: { ...status.workflow, path: '.gitlab/ci/suite-deploy-production.yml' },
      servers: [
        { serverId: 's1', state: 'installed', fingerprint: `SHA256:${'a'.repeat(43)}`, keyPlace: 'home' },
        { serverId: 's2', state: 'none', fingerprint: null, keyPlace: null },
      ],
      jumps: [
        {
          host: 'bastion.example.com',
          port: 22,
          user: 'jump',
          state: 'installed',
          fingerprint: `SHA256:${'a'.repeat(43)}`,
          keyPlace: 'jump',
        },
      ],
    };
    expect(DeployCiStatusSchema.safeParse(several).success).toBe(true);
    const badJump = { ...several.jumps[0], user: 'root; rm' };
    expect(DeployCiStatusSchema.safeParse({ ...several, jumps: [badJump] }).success).toBe(false);
  });
});

describe('push-to-deploy through jump hosts (2.69.0)', () => {
  it('gives a jump host a line with all four parts: restrict, port-forwarding, permitopen and /bin/false', () => {
    expect(SshCiJumpKeyLineSchema.safeParse(jumpLine).success).toBe(true);
    for (const bad of [
      jumpLine.replace('restrict,', ''),
      jumpLine.replace('port-forwarding,', ''),
      jumpLine.replace('permitopen="10.0.0.5:22",', ''),
      jumpLine.replace(',command="/bin/false"', ''),
      jumpLine.replace('/bin/false', '/bin/sh'),
      jumpLine.replace('10.0.0.5:22', '*:22'),
      jumpLine.replace('10.0.0.5:22', '10.0.0.5:*'),
      jumpLine.replace('10.0.0.5:22', '10.0.0.5:0'),
      jumpLine.replace('10.0.0.5:22', '10.0.0.5:65536'),
      jumpLine.replace('10.0.0.5:22', '10.0.0.5'),
      jumpLine.replace('restrict,', 'restrict,pty,'),
      jumpLine.replace('suite-cijump-production', 'suite-ci-production'),
      jumpLine.replace('ssh-ed25519', 'ssh-rsa'),
      `${jumpLine}\nssh-ed25519 ${ed25519} extra`,
    ])
      expect(SshCiJumpKeyLineSchema.safeParse(bad).success, bad).toBe(false);
  });

  it('opens tunnels to several ends, an IPv6 one in brackets, and no more than one per Server', () => {
    const ends = (list: string[]) =>
      jumpLine.replace('permitopen="10.0.0.5:22",', list.map((end) => `permitopen="${end}",`).join(''));
    expect(SshCiJumpKeyLineSchema.safeParse(ends(['app1.internal:22', '[2001:db8::5]:2222'])).success).toBe(
      true,
    );
    expect(SshCiJumpKeyLineSchema.safeParse(ends(['2001:db8::5:22'])).success).toBe(false);
    const all = Array.from({ length: DEPLOY_SERVERS_MAX }, (_, i) => `app${i}.internal:22`);
    expect(SshCiJumpKeyLineSchema.safeParse(ends(all)).success).toBe(true);
    expect(SshCiJumpKeyLineSchema.safeParse(ends([...all, 'one-more:22'])).success).toBe(false);
  });

  it('keeps a Server’s line and a jump host’s line apart', () => {
    const several = { ...plan, servers: [server('s1', true)], jumps: [jump] };
    expect(DeployCiPlanSchema.safeParse(several).success).toBe(true);
    for (const patch of [
      { keyLine: serverLine },
      { keyPlace: 'home' },
      { host: 'bastion example' },
      { host: '[2001:db8::1]' },
      { port: 0 },
    ])
      expect(
        DeployCiPlanSchema.safeParse({ ...several, jumps: [{ ...jump, ...patch }] }).success,
        JSON.stringify(patch),
      ).toBe(false);
    expect(
      DeployCiPlanSchema.safeParse({ ...several, jumps: [{ ...jump, host: '2001:db8::1' }] }).success,
    ).toBe(true);
    expect(DeployCiPlanSchema.safeParse({ ...several, jumps: [{ ...jump, keyLine: null }] }).success).toBe(
      true,
    );
    const many = Array.from({ length: DEPLOY_CI_JUMPS_MAX + 1 }, () => jump);
    expect(DeployCiPlanSchema.safeParse({ ...several, jumps: many }).success).toBe(false);
  });
});
