import { withBrand } from '@suite/brand';
import type { CloudFailureReason, CloudTool, SuiteError } from '@suite/contracts';

import { redact } from '#core/server/logger';
import { redactSecretShapes } from '#core/util/redact';

// WP 5.19 plan §3.9: a cloud tool's failure, read from its stderr. Each known message gets a reason (the form adds its
// own locale text by it) and the core's English hint naming the next action. Matching is case-insensitive and runs on
// the redacted text, which is also all that leaves as the error's detail.

export type CloudPhase = 'tunnel' | 'token';

/**
 * What the hints may name: the connection's profile, or its namespace (both passed `cloudProblems` first), and whether
 * the tool was listing for a picker rather than opening a tunnel.
 */
export interface CloudFailureContext {
  profile?: string | null;
  namespace?: string | null;
  picker?: boolean;
}

/** The end of stderr kept as the detail, in characters. */
const DETAIL_LENGTH = 2048;

/** Where a cloud tool's path is set: the settings' own words, in every hint that sends you there. */
export const TOOL_SETTINGS = 'Settings → Cloud tools';

type Hint = string | ((context: CloudFailureContext) => string);

interface Row {
  patterns: RegExp[];
  reason: CloudFailureReason;
  hint: Hint;
}

const PORT_IN_USE = withBrand('Another program took the local port. {brand} tries another one; try again.');

/** `aws` and the Session Manager plugin, whose output reaches the core through `aws`. */
const AWS_ROWS: Row[] = [
  {
    patterns: [
      /SSO session associated with this profile has expired/i,
      /Token has expired and refresh failed/i,
      /Error loading SSO Token/i,
    ],
    reason: 'signInExpired',
    hint: ({ profile }) =>
      `Run \`aws sso login${profile ? ` --profile ${profile}` : ''}\` in a terminal, then try again.`,
  },
  {
    patterns: [/Unable to locate credentials/i],
    reason: 'noCredentials',
    hint: 'Choose a profile, run `aws configure`, or enter an access key.',
  },
  {
    patterns: [/The config profile \(.*?\) could not be found/i],
    reason: 'profileMissing',
    hint: "Check the profile's name; `aws configure list-profiles` lists them.",
  },
  {
    patterns: [/You must specify a region/i],
    reason: 'regionMissing',
    hint: 'Enter a region, or set one for the profile.',
  },
  // Review of #494, L1: a region with no SSM endpoint, and keys that are expired or wrong. None is retried.
  {
    patterns: [/Could not connect to the endpoint URL/i],
    reason: 'regionMissing',
    hint: "Check the region: aws couldn't reach SSM's endpoint for it. If the region is right, check the network.",
  },
  {
    patterns: [/ExpiredTokenException/i, /security token included in the request is expired/i],
    reason: 'signInExpired',
    hint: 'The credentials have expired: sign in again (for example `aws sso login`) or enter new keys, then try again.',
  },
  {
    patterns: [
      /UnrecognizedClientException/i,
      /InvalidSignatureException/i,
      /SignatureDoesNotMatch/i,
      /security token included in the request is invalid/i,
    ],
    reason: 'denied',
    hint: "AWS didn't accept the access key or its secret: check both in the connection's tunnel settings.",
  },
  {
    patterns: [/AccessDeniedException/i, /is not authorized to perform/i],
    reason: 'denied',
    hint: 'Your AWS identity needs `ssm:StartSession` on this target (and the document).',
  },
  {
    patterns: [/TargetNotConnected/i],
    reason: 'targetUnreachable',
    hint: "The instance's SSM agent isn't connected: check it's running and can reach SSM.",
  },
  {
    patterns: [/InvalidTarget/i, /InvalidInstanceId/i],
    reason: 'targetNotFound',
    hint: 'Check the instance id and the region.',
  },
  {
    patterns: [/SessionManagerPlugin is not found/i],
    reason: 'toolMissing',
    hint: `Install the Session Manager plugin, or set its path in ${TOOL_SETTINGS}.`,
  },
  { patterns: [/bind: address already in use/i], reason: 'portInUse', hint: PORT_IN_USE },
];

const KUBECTL_ROWS: Row[] = [
  {
    patterns: [/Error from server \(Forbidden\)/i, /is forbidden: User/i],
    reason: 'denied',
    hint: ({ namespace, picker }) =>
      `Your Kubernetes user needs ${picker ? '`get` and `list` on pods and services' : '`create` on `pods/portforward`'} in ${namespace ? `\`${namespace}\`` : 'the namespace'}.`,
  },
  {
    patterns: [/Error from server \(NotFound\)/i],
    reason: 'targetNotFound',
    hint: 'Check the pod or service name and the namespace.',
  },
  {
    patterns: [/context ".*?" does not exist/i, /no context exists/i],
    reason: 'profileMissing',
    hint: 'Choose a context from the kubeconfig.',
  },
  {
    // Matched on redacted stderr, where `credentials: …` is masked: so not on the text after it.
    patterns: [/You must be logged in to the server/i, /Unauthorized/i, /getting credentials\b/i],
    reason: 'signInExpired',
    hint: 'Sign in to the cluster again (for example `aws sso login` or `gcloud auth login`), then try again.',
  },
  {
    patterns: [/pod is not running/i, /timed out waiting for the condition/i],
    reason: 'targetUnreachable',
    hint: "The pod isn't running: check it with `kubectl get pods`.",
  },
  {
    patterns: [/Unable to connect to the server/i, /i\/o timeout/i, /no such host/i],
    reason: 'targetUnreachable',
    hint: withBrand("{brand} couldn't reach the cluster's API server."),
  },
  {
    patterns: [/unable to listen on (any of the requested )?port/i, /address already in use/i],
    reason: 'portInUse',
    hint: PORT_IN_USE,
  },
];

/** `az`, and the Entra ID codes it (and the core's own client-secret sign-in) reports. */
const AZ_ROWS: Row[] = [
  {
    patterns: [/Please run 'az login'/i, /AADSTS700082/i, /AADSTS50173/i],
    reason: 'signInExpired',
    hint: 'Run `az login` in a terminal, then try again.',
  },
  {
    patterns: [/AADSTS7000215/i, /AADSTS7000222/i],
    reason: 'denied',
    hint: 'The client secret is wrong or expired.',
  },
  {
    patterns: [/AADSTS700016/i, /AADSTS90002/i],
    reason: 'targetNotFound',
    hint: 'Check the tenant and the client id.',
  },
];

/** `cloud-sql-proxy` (B10, 2.75.0): its Application Default Credentials, IAM roles and the instance it names. */
const CLOUD_SQL_PROXY_ROWS: Row[] = [
  {
    patterns: [/invalid_grant/i, /invalid_rapt/i, /Reauthentication (?:is )?(?:failed|needed)/i],
    reason: 'signInExpired',
    hint: 'Run `gcloud auth application-default login` in a terminal, then try again.',
  },
  {
    patterns: [/could not find default credentials/i],
    reason: 'noCredentials',
    hint: 'Run `gcloud auth application-default login` in a terminal, or set GOOGLE_APPLICATION_CREDENTIALS.',
  },
  {
    patterns: [/Error 403/i, /PERMISSION_DENIED/i, /NOT_AUTHORIZED/i, /has not been used in project/i],
    reason: 'denied',
    hint: 'Your identity needs the Cloud SQL Client and Cloud SQL Instance User roles, and the Cloud SQL Admin API must be on.',
  },
  {
    patterns: [/Error 404/i, /invalid instance connection name/i, /instance does not exist/i],
    reason: 'targetNotFound',
    hint: 'Check the instance connection name, project:region:instance.',
  },
  {
    patterns: [/does not have IP of type/i],
    reason: 'targetUnreachable',
    hint: 'The instance has no IP of that type: choose public, private or Private Service Connect as it has.',
  },
  {
    patterns: [/address already in use/i],
    reason: 'portInUse',
    hint: 'Try again: another local port is chosen.',
  },
];

const ROWS: Record<CloudTool, Row[]> = {
  aws: AWS_ROWS,
  sessionManagerPlugin: AWS_ROWS,
  kubectl: KUBECTL_ROWS,
  az: AZ_ROWS,
  cloudSqlProxy: CLOUD_SQL_PROXY_ROWS,
};

/** How each tool is named in a message. */
const TOOL_NAMES: Record<CloudTool, string> = {
  aws: 'aws',
  sessionManagerPlugin: 'session-manager-plugin',
  kubectl: 'kubectl',
  az: 'az',
  cloudSqlProxy: 'cloud-sql-proxy',
};

/** The message's end, by reason. */
const REASON_TEXT: Partial<Record<CloudFailureReason, string>> = {
  toolMissing: 'the Session Manager plugin was not found',
  signInExpired: 'the sign-in has expired',
  noCredentials: 'no credentials were found',
  profileMissing: 'the profile or context was not found',
  regionMissing: 'the region is missing or unknown',
  denied: 'access was denied',
  targetNotFound: 'the target was not found',
  targetUnreachable: "the target isn't reachable",
  portInUse: 'the local port is in use',
};

/** stderr as it may be shown or matched: secret-named values, URL credentials and secret shapes masked. */
const redacted = (stderr: string): string => redactSecretShapes(redact(stderr) as string);

/**
 * The reason and hint for a failed cloud tool's stderr, by §3.9's rows for that tool in order (the first match wins), or
 * null when no row matches. `stderr` is matched as given: `cloudToolFailed` passes it redacted.
 */
export function classifyCloudFailure(
  tool: CloudTool,
  phase: CloudPhase,
  stderr: string,
  context: CloudFailureContext = {},
): { reason: CloudFailureReason; hint: string } | null {
  void phase; // the rows are the same for both: a token's `aws` fails like a tunnel's
  const row = ROWS[tool].find(({ patterns }) => patterns.some((pattern) => pattern.test(stderr)));
  if (!row) return null;
  return { reason: row.reason, hint: typeof row.hint === 'string' ? row.hint : row.hint(context) };
}

/**
 * The TOOL_FAILED for a cloud tool that failed: `data: { phase, tool, reason }`, the hint, and the redacted end of
 * stderr (2 KiB) as the detail. An unmatched failure is reason `exited`, with `data.exitCode` (null after a signal).
 */
export function cloudToolFailed(
  tool: CloudTool,
  phase: CloudPhase,
  stderr: string,
  exitCode: number | null,
  context: CloudFailureContext = {},
): SuiteError {
  const text = redacted(stderr);
  const detail = text.trim() === '' ? {} : { detail: text.slice(-DETAIL_LENGTH) };
  const name = TOOL_NAMES[tool];
  const known = classifyCloudFailure(tool, phase, text, context);
  if (known)
    return {
      code: 'TOOL_FAILED',
      message: `${name} failed: ${REASON_TEXT[known.reason] ?? known.reason}`,
      hint: known.hint,
      retryable: false,
      ...detail,
      data: { phase, tool, reason: known.reason },
    };
  return {
    code: 'TOOL_FAILED',
    message: exitCode === null ? `${name} stopped` : `${name} failed (exit code ${exitCode})`,
    retryable: false,
    ...detail,
    data: { phase, tool, reason: 'exited', exitCode },
  };
}
