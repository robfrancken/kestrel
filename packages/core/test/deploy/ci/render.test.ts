import { brand } from '@suite/brand';
import {
  DEPLOY_CI_VARIABLE_PATTERN,
  DEPLOY_CI_WORKFLOW_PATH_PATTERN,
  SshCiJumpKeyLineSchema,
  SshCiKeyLineSchema,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { ciKeyPair } from '#core/applets/deploy/ci/keys';
import {
  CI_VARIABLE,
  ciJumpKeyLine,
  ciKeyLine,
  GITLAB_IMAGE,
  jumpLineEnvironment,
  ciScriptPath,
  hostKeyLine,
  keyLineEnvironment,
  workflowHeader,
  workflowPath,
  workflowText,
  type CiRoute,
  type WorkflowInput,
} from '#core/applets/deploy/ci/render';

// Deploy Phase 4 plan §3.6 (DEPLOY-43; review focus 6): what push-to-deploy writes, rendered from checked values. The
// key line's forced command runs only the environment's deploy script, and names the same environment as its comment
// (review of #394). The workflow quotes the branch, and refuses one GitHub would read as a pattern or YAML as syntax
// (git allows `,`, `]`, `#` and `{` in a branch name); the Server's host keys are pinned in it, and the private key
// reaches ssh only through the CI's secret.

const exe = brand.executableName;
const pair = ciKeyPair(`${exe}-ci-production`);
const home = '/home/deploy';

describe('the key line', () => {
  it('forces the environment’s deploy script, with every forwarding and the pty off', () => {
    const line = ciKeyLine(home, 'production', pair.publicKey);
    expect(line).toBe(
      `command="${home}/.${exe}/ci/deploy-production.sh",no-port-forwarding,no-agent-forwarding,` +
        `no-X11-forwarding,no-pty,no-user-rc ${pair.publicKey} ${exe}-ci-production`,
    );
    expect(SshCiKeyLineSchema.safeParse(line).success).toBe(true);
    expect(ciScriptPath(home, 'production')).toBe(`${home}/.${exe}/ci/deploy-production.sh`);
    expect(keyLineEnvironment(line)).toBe('production');
  });

  it('ties the forced command’s environment to the comment’s', () => {
    const line = ciKeyLine(home, 'production', pair.publicKey);
    const crossed = line.replace('deploy-production.sh', 'deploy-staging.sh');
    // The contract refuses it too since 2.41.0 (the review of #411).
    expect(SshCiKeyLineSchema.safeParse(crossed).success).toBe(false);
    expect(keyLineEnvironment(crossed)).toBeNull();
    expect(keyLineEnvironment(`${line} extra`)).toBeNull();
    expect(keyLineEnvironment(pair.publicKey)).toBeNull();
  });

  it('refuses a home or a key it can’t render as one plain line', () => {
    for (const bad of ['/home/de"ploy', 'relative', '/home/../etc', '/home/a b'])
      expect(() => ciKeyLine(bad, 'production', pair.publicKey), bad).toThrow(
        expect.objectContaining({ data: { reason: 'unsafeValue', field: 'home' } }),
      );
    expect(() => ciKeyLine(home, 'production', 'ssh-rsa AAAAB3NzaC1yc2E')).toThrow();
  });
});

const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEDq2YwdpoRK1h056y8Ht/n9Ws4/heeS0NPElT0W3Rw';
const web1: CiRoute = { host: 'web-1.example.com', port: 22, user: 'deploy', hostKeys: [HOST_KEY], hops: [] };

describe('the workflow', () => {
  const input: WorkflowInput = {
    provider: 'github',
    environmentKey: 'production',
    branch: 'release/1.2',
    servers: [web1],
  };
  const withServer = (patch: Partial<CiRoute>): WorkflowInput => ({
    ...input,
    servers: [{ ...web1, ...patch }],
  });
  const hostKeys = [HOST_KEY];

  it('lives at its own path, with the header it is told by, and names the CI variable', () => {
    expect(workflowPath('github', 'production')).toBe(`.github/workflows/${exe}-deploy-production.yml`);
    expect(workflowPath('gitlab', 'production')).toBe(`.gitlab/ci/${exe}-deploy-production.yml`);
    for (const provider of ['github', 'gitlab'] as const)
      expect(DEPLOY_CI_WORKFLOW_PATH_PATTERN.test(workflowPath(provider, 'production'))).toBe(true);
    expect(DEPLOY_CI_VARIABLE_PATTERN.test(CI_VARIABLE)).toBe(true);
    expect(CI_VARIABLE.endsWith('_DEPLOY_KEY')).toBe(true);
    const text = workflowText(input);
    expect(text.split('\n')[0]).toBe(workflowHeader('production'));
  });

  it('deploys on a push to the branch, quoted as a YAML string', () => {
    const text = workflowText(input);
    expect(text).toContain('    branches: ["release/1.2"]\n');
    // An environment named `yes` or `null` stays a string.
    expect(text).toContain('    environment: "production"\n');
  });

  it('refuses a branch GitHub would read as a pattern, or YAML as syntax', () => {
    for (const branch of ['feature,x', 'a]b', 'x#y', 'a{b', '!main', 'a+b', 'a b', 'x"y', 'a\\b'])
      expect(() => workflowText({ ...input, branch }), branch).toThrow(
        expect.objectContaining({ data: { reason: 'unsafeValue', field: 'branch' } }),
      );
  });

  it('pins the Server’s host keys, takes the key from the secret through the environment, and sends the SHA', () => {
    const text = workflowText(withServer({ port: 2222 }));
    expect(text).toContain(`DEPLOY_KEY: \${{ secrets.${CI_VARIABLE} }}`);
    expect(text).toContain(`'[web-1.example.com]:2222 ${HOST_KEY}'`);
    expect(text).toContain('-o StrictHostKeyChecking=yes');
    expect(text).toContain('-p 2222 -- \'deploy@web-1.example.com\' "$GITHUB_SHA"');
    // The secret is never in the script's text, only in its environment.
    expect(text.split('\n').filter((line) => line.includes('secrets.'))).toHaveLength(1);
    expect(workflowText(input)).toContain(`'web-1.example.com ${HOST_KEY}'`);
  });

  it('refuses a host, a user or host keys it can’t pin as they are', () => {
    expect(() => workflowText(withServer({ host: "web'1" }))).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'host' } }),
    );
    expect(() => workflowText(withServer({ user: 'de ploy' }))).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'user' } }),
    );
    expect(() => workflowText(withServer({ hostKeys: [] }))).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'hostKeys' } }),
    );
  });

  it('reads a host key file’s line as its type and blob only', () => {
    expect(hostKeyLine(`${hostKeys[0]} root@web-1`)).toBe(hostKeys[0]);
    expect(hostKeyLine('ecdsa-sha2-nistp256 AAAAE2VjZHNh= x')).toBe('ecdsa-sha2-nistp256 AAAAE2VjZHNh=');
    for (const bad of ['', 'ssh-dss AAAAB3', "ssh-ed25519 AAAA'x", 'ssh-ed25519'])
      expect(hostKeyLine(bad), bad).toBeNull();
  });
});

describe('the GitLab job (2.69.0)', () => {
  const input: WorkflowInput = {
    provider: 'gitlab',
    environmentKey: 'production',
    branch: 'main',
    servers: [web1],
  };

  it('runs in a pinned Alpine with openssh-client, one deploy at a time, on a push to the branch', () => {
    const text = workflowText(input);
    expect(text.split('\n')[0]).toBe(workflowHeader('production'));
    expect(text).toContain(`${exe}-deploy-production:\n  stage: deploy\n  image: ${GITLAB_IMAGE}\n`);
    expect(GITLAB_IMAGE).toMatch(/^alpine:3\.(2[2-9]|[3-9]\d)$/);
    expect(text).toContain('apk add --no-cache openssh-client');
    expect(text).toContain(`  resource_group: "${exe}-deploy-production"\n`);
    expect(text).toContain(`    - if: '$CI_COMMIT_BRANCH == "main"'\n`);
    expect(text).toContain('  environment: "production"\n');
  });

  it('takes the key from the File-type variable into a file only the job reads, and sends $CI_COMMIT_SHA', () => {
    const text = workflowText(input);
    expect(text).toContain(`printf '%s\\n' "$(cat "$${CI_VARIABLE}")" > "$DEPLOY_DIR/deploy_key"`);
    expect(text.indexOf('umask 077')).toBeLessThan(text.indexOf('deploy_key'));
    expect(text).toContain(`-- 'deploy@web-1.example.com' "$CI_COMMIT_SHA"`);
    expect(text).not.toContain('secrets.');
  });
});

describe('a workflow for several Servers (2.69.0)', () => {
  const web2: CiRoute = { ...web1, host: 'web-2.example.com' };
  const text = workflowText({
    provider: 'github',
    environmentKey: 'production',
    branch: 'main',
    servers: [web1, web2],
  });
  const at = (line: string) => {
    const found = text.indexOf(line);
    expect(found, line).toBeGreaterThan(0);
    return found;
  };

  it('prepares every Server, preswitches each in turn, the migrate one first, then switches every one', () => {
    expect(at('all prepare || fail')).toBeLessThan(at('on1 preswitch || fail'));
    expect(at('on1 preswitch || fail')).toBeLessThan(at('on2 preswitch || fail'));
    expect(at('on2 preswitch || fail')).toBeLessThan(at('all switch'));
    expect(text).toContain(`-- 'deploy@web-1.example.com' "$GITHUB_SHA $1"`);
    expect(text).toContain(`-- 'deploy@web-2.example.com' "$GITHUB_SHA $1"`);
  });

  it('aborts every Server when one fails before any switch', () => {
    expect(text).toContain('fail() { on1 abort || true; on2 abort || true; exit 1; }');
    expect(text).not.toMatch(/all switch \|\| fail/);
  });

  it('is a shell bash reads', async () => {
    const { spawnSync } = await import('node:child_process');
    const shell = text.slice(text.indexOf('run: |') + 'run: |'.length).replace(/^ {10}/gm, '');
    expect(spawnSync('bash', ['-n', '-c', shell]).status).toBe(0);
  });
});

describe('through jump hosts (2.69.0)', () => {
  const BASTION_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';
  const bastion = { host: 'bastion.example.com', port: 2222, user: 'jump', hostKeys: [BASTION_KEY] };
  const routed: CiRoute = { ...web1, host: '10.0.0.5', hops: [bastion] };

  it('jumps with the job’s ssh config, which holds the key and the pins, and pins every hop’s host key', () => {
    for (const provider of ['github', 'gitlab'] as const) {
      const text = workflowText({
        provider,
        environmentKey: 'production',
        branch: 'main',
        servers: [routed],
      });
      expect(text).toContain(`-J 'jump@bastion.example.com:2222' -p 22 -- 'deploy@10.0.0.5'`);
      expect(text).toContain(`'[bastion.example.com]:2222 ${BASTION_KEY}'`);
      expect(text).toContain(`'10.0.0.5 ${HOST_KEY}'`);
      expect(text).toMatch(/'Host \*' " {2}IdentityFile \\".*\/deploy_key\\"" ' {2}IdentitiesOnly yes'/);
      expect(text).toContain("'  StrictHostKeyChecking yes'");
    }
  });

  it('refuses a hop it can’t name or pin as it is', () => {
    const servers = (hop: object) => [{ ...routed, hops: [{ ...bastion, ...hop }] }];
    const base = { provider: 'github' as const, environmentKey: 'production', branch: 'main' };
    for (const [hop, field] of [
      [{ host: 'bastion example' }, 'host'],
      [{ user: 'root;x' }, 'user'],
      [{ port: 0 }, 'port'],
      [{ hostKeys: [] }, 'hostKeys'],
    ] as const)
      expect(() => workflowText({ ...base, servers: servers(hop) }), field).toThrow(
        expect.objectContaining({ data: { reason: 'unsafeValue', field } }),
      );
  });
});

describe('a jump host’s line (2.69.0)', () => {
  it('has all four parts: restrict, port-forwarding, permitopen to each end, and /bin/false', () => {
    const line = ciJumpKeyLine('production', pair.publicKey, [
      { host: 'web-1.internal', port: 22 },
      { host: '2001:db8::5', port: 2222 },
    ]);
    expect(line).toBe(
      'restrict,port-forwarding,permitopen="web-1.internal:22",permitopen="[2001:db8::5]:2222",' +
        `command="/bin/false" ${pair.publicKey} ${exe}-cijump-production`,
    );
    expect(SshCiJumpKeyLineSchema.safeParse(line).success).toBe(true);
    expect(jumpLineEnvironment(line)).toBe('production');
    // A Server's line is never a jump host's, nor the other way round.
    expect(jumpLineEnvironment(ciKeyLine(home, 'production', pair.publicKey))).toBeNull();
    expect(keyLineEnvironment(line)).toBeNull();
  });

  it('refuses an end it can’t name, none, or more than one per Server', () => {
    for (const ends of [
      [],
      [{ host: '*', port: 22 }],
      [{ host: 'web-1"x', port: 22 }],
      [{ host: 'web-1', port: 70_000 }],
      Array.from({ length: 17 }, (_, i) => ({ host: `web-${i}`, port: 22 })),
    ])
      expect(() => ciJumpKeyLine('production', pair.publicKey, ends), JSON.stringify(ends)).toThrow();
  });
});
