import { brand } from '@suite/brand';
import {
  DEPLOY_CI_VARIABLE_PATTERN,
  DEPLOY_CI_WORKFLOW_PATH_PATTERN,
  SshCiKeyLineSchema,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { ciKeyPair } from '#core/applets/deploy/ci/keys';
import {
  CI_VARIABLE,
  ciKeyLine,
  ciScriptPath,
  hostKeyLine,
  keyLineEnvironment,
  workflowHeader,
  workflowPath,
  workflowText,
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
    // The contract's pattern alone lets the two differ; the core never takes such a line as its own.
    expect(SshCiKeyLineSchema.safeParse(crossed).success).toBe(true);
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

describe('the workflow', () => {
  const input = {
    environmentKey: 'production',
    branch: 'release/1.2',
    host: 'web-1.example.com',
    port: 22,
    user: 'deploy',
    hostKeys: ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEDq2YwdpoRK1h056y8Ht/n9Ws4/heeS0NPElT0W3Rw'],
  };

  it('lives at its own path, with the header it is told by, and names the CI variable', () => {
    expect(workflowPath('production')).toBe(`.github/workflows/${exe}-deploy-production.yml`);
    expect(DEPLOY_CI_WORKFLOW_PATH_PATTERN.test(workflowPath('production'))).toBe(true);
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
    const text = workflowText({ ...input, port: 2222 });
    expect(text).toContain(`DEPLOY_KEY: \${{ secrets.${CI_VARIABLE} }}`);
    expect(text).toContain(`'[web-1.example.com]:2222 ${input.hostKeys[0]}'`);
    expect(text).toContain('-o StrictHostKeyChecking=yes');
    expect(text).toContain('-p 2222 -- \'deploy@web-1.example.com\' "$GITHUB_SHA"');
    // The secret is never in the script's text, only in its environment.
    expect(text.split('\n').filter((line) => line.includes('secrets.'))).toHaveLength(1);
    expect(workflowText(input)).toContain(`'web-1.example.com ${input.hostKeys[0]}'`);
  });

  it('refuses a host, a user or host keys it can’t pin as they are', () => {
    expect(() => workflowText({ ...input, host: "web'1" })).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'host' } }),
    );
    expect(() => workflowText({ ...input, user: 'de ploy' })).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'user' } }),
    );
    expect(() => workflowText({ ...input, hostKeys: [] })).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'hostKeys' } }),
    );
  });

  it('reads a host key file’s line as its type and blob only', () => {
    expect(hostKeyLine(`${input.hostKeys[0]} root@web-1`)).toBe(input.hostKeys[0]);
    expect(hostKeyLine('ecdsa-sha2-nistp256 AAAAE2VjZHNh= x')).toBe('ecdsa-sha2-nistp256 AAAAE2VjZHNh=');
    for (const bad of ['', 'ssh-dss AAAAB3', "ssh-ed25519 AAAA'x", 'ssh-ed25519'])
      expect(hostKeyLine(bad), bad).toBeNull();
  });
});
