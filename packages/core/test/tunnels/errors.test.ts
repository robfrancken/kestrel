import { withBrand } from '@suite/brand';
import type { CloudFailureReason, CloudTool } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { classifyCloudFailure, cloudToolFailed } from '#core/tunnels/errors';

// WP 5.19 plan §3.9: a cloud tool's failure, from its stderr, gets a reason and a hint naming the next action.

const ROWS: [CloudTool, string, CloudFailureReason][] = [
  ['aws', 'Error loading SSO Token: Token for my-sso does not exist', 'signInExpired'],
  [
    'aws',
    'The SSO session associated with this profile has expired or is otherwise invalid.',
    'signInExpired',
  ],
  ['aws', 'Error when retrieving token from sso: Token has expired and refresh failed', 'signInExpired'],
  [
    'aws',
    'Unable to locate credentials. You can configure credentials by running "aws configure".',
    'noCredentials',
  ],
  ['aws', 'The config profile (prod) could not be found', 'profileMissing'],
  [
    'aws',
    'You must specify a region. You can also configure your region by running "aws configure".',
    'regionMissing',
  ],
  ['aws', 'An error occurred (AccessDeniedException) when calling the StartSession operation', 'denied'],
  ['aws', 'User: arn:aws:iam::1:user/ada is not authorized to perform: ssm:StartSession', 'denied'],
  [
    'aws',
    'An error occurred (TargetNotConnected) when calling the StartSession operation',
    'targetUnreachable',
  ],
  ['aws', 'An error occurred (InvalidTarget) when calling the StartSession operation', 'targetNotFound'],
  ['aws', 'An error occurred (InvalidInstanceId) when calling the StartSession operation', 'targetNotFound'],
  ['aws', 'SessionManagerPlugin is not found. Please refer to SessionManager Documentation', 'toolMissing'],
  ['aws', 'listen tcp 127.0.0.1:41234: bind: address already in use', 'portInUse'],
  ['sessionManagerPlugin', 'listen tcp 127.0.0.1:41234: bind: address already in use', 'portInUse'],
  [
    'kubectl',
    'Error from server (Forbidden): pods "pg-0" is forbidden: User "ada" cannot create resource',
    'denied',
  ],
  ['kubectl', 'error upgrading connection: pods "pg-0" is forbidden: User "ada" cannot create', 'denied'],
  ['kubectl', 'Error from server (NotFound): services "postgres" not found', 'targetNotFound'],
  ['kubectl', 'error: context "prod" does not exist', 'profileMissing'],
  ['kubectl', 'error: no context exists with the name: "prod"', 'profileMissing'],
  ['kubectl', 'error: You must be logged in to the server (Unauthorized)', 'signInExpired'],
  [
    'kubectl',
    'Unable to connect to the server: getting credentials: exec: executable aws failed',
    'signInExpired',
  ],
  ['kubectl', 'Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout', 'targetUnreachable'],
  [
    'kubectl',
    'Unable to connect to the server: dial tcp: lookup x.eks.amazonaws.com: no such host',
    'targetUnreachable',
  ],
  ['kubectl', 'Unable to listen on port 5432: Listeners failed to create', 'portInUse'],
  ['kubectl', 'error: unable to listen on any of the requested ports: [{5432 5432}]', 'portInUse'],
  ['az', "ERROR: Please run 'az login' to setup account.", 'signInExpired'],
  ['az', 'AADSTS700082: The refresh token has expired due to inactivity.', 'signInExpired'],
  ['az', 'AADSTS50173: The provided grant has expired due to it being revoked.', 'signInExpired'],
  ['az', 'AADSTS7000215: Invalid client secret provided.', 'denied'],
  ['az', 'AADSTS7000222: The provided client secret keys are expired.', 'denied'],
  ['az', "AADSTS700016: Application with identifier 'x' was not found", 'targetNotFound'],
  ['az', "AADSTS90002: Tenant 'x' not found.", 'targetNotFound'],
];

describe('classifyCloudFailure', () => {
  it.each(ROWS)('%s: %s → %s', (tool, stderr, reason) => {
    expect(classifyCloudFailure(tool, 'tunnel', stderr)?.reason).toBe(reason);
  });

  it('matches without regard to case', () => {
    expect(classifyCloudFailure('aws', 'tunnel', 'UNABLE TO LOCATE CREDENTIALS')?.reason).toBe(
      'noCredentials',
    );
  });

  it("doesn't match another tool's rows", () => {
    expect(classifyCloudFailure('az', 'token', 'Unable to locate credentials')).toBeNull();
    expect(classifyCloudFailure('aws', 'tunnel', 'Error from server (Forbidden)')).toBeNull();
  });

  it('returns null for an unknown failure', () => {
    expect(classifyCloudFailure('kubectl', 'tunnel', 'something else went wrong')).toBeNull();
  });

  it('names the next action, with the profile and namespace when known', () => {
    expect(classifyCloudFailure('aws', 'tunnel', 'Error loading SSO Token', { profile: 'dev' })?.hint).toBe(
      'Run `aws sso login --profile dev` in a terminal, then try again.',
    );
    expect(classifyCloudFailure('aws', 'tunnel', 'Error loading SSO Token')?.hint).toBe(
      'Run `aws sso login` in a terminal, then try again.',
    );
    expect(
      classifyCloudFailure('kubectl', 'tunnel', 'Error from server (Forbidden)', { namespace: 'data' })?.hint,
    ).toBe('Your Kubernetes user needs `create` on `pods/portforward` in `data`.');
    expect(classifyCloudFailure('kubectl', 'tunnel', 'Unable to connect to the server')?.hint).toBe(
      withBrand("{brand} couldn't reach the cluster's API server."),
    );
  });
});

describe('cloudToolFailed', () => {
  it('builds TOOL_FAILED with the phase, tool, reason and hint', () => {
    const error = cloudToolFailed(
      'aws',
      'tunnel',
      'An error occurred (TargetNotConnected) when calling',
      254,
    );
    expect(error).toMatchObject({
      code: 'TOOL_FAILED',
      retryable: false,
      data: { phase: 'tunnel', tool: 'aws', reason: 'targetUnreachable' },
      hint: "The instance's SSM agent isn't connected: check it's running and can reach SSM.",
      detail: 'An error occurred (TargetNotConnected) when calling',
    });
    expect(error.message).toBe("aws failed: the target isn't reachable");
  });

  it("gives an unmatched failure reason 'exited' and its exit code", () => {
    expect(cloudToolFailed('kubectl', 'tunnel', 'boom', 3)).toMatchObject({
      code: 'TOOL_FAILED',
      message: 'kubectl failed (exit code 3)',
      data: { phase: 'tunnel', tool: 'kubectl', reason: 'exited', exitCode: 3 },
      detail: 'boom',
    });
    expect(cloudToolFailed('az', 'token', '', null)).toMatchObject({
      message: 'az stopped',
      data: { phase: 'token', tool: 'az', reason: 'exited', exitCode: null },
    });
    expect(cloudToolFailed('az', 'token', '', null).detail).toBeUndefined();
  });

  it('keeps only the redacted last 2 KiB of stderr as the detail', () => {
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJlLWJ5dGVz';
    const stderr = `${'x'.repeat(5000)}\nmysql://root:hunter22@db token ${jwt}`;
    const error = cloudToolFailed('aws', 'token', stderr, 255);
    expect(error.detail!.length).toBeLessThanOrEqual(2048);
    expect(error.detail).toMatch(/\[redacted\]$/);
    expect(JSON.stringify(error)).not.toContain('hunter22');
    expect(JSON.stringify(error)).not.toContain(jwt);
  });

  it('classifies the redacted text, so a secret never decides the reason', () => {
    expect(
      cloudToolFailed('az', 'token', "ERROR: Please run 'az login' to setup account.", 1).data,
    ).toMatchObject({ reason: 'signInExpired' });
  });
});
