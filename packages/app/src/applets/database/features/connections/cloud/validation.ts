import {
  CloudFailureDataSchema,
  cloudConflict,
  type CloudFieldProblem,
  type SuiteError,
} from '@suite/contracts';

import type { ValidationErrors } from '../composables/validation';
import type { FormDraft } from '../stores/draft';
import { sharesAws, type AwsOwner } from './rules';

// The cloud sections' inline validation (WP 5.19 PR 7), in the form's terms (composables/validation.ts): errors are
// locale keys by the draft path the core also names (`tunnel.target`, `auth.clientId`, `user`). The form checks what
// the contract's schemas would refuse without saying which field (blanks, ports, the access key id's format) and
// `cloudConflict`; the core's `cloudProblems` checks the rest and its INVALID_INPUT marks the fields it names.

const REQUIRED = 'connections.validation.required';
const PORT = 'connections.validation.port';
const ACCESS_KEY_ID = /^[A-Z0-9]{16,128}$/;
const PROBLEMS: readonly CloudFieldProblem['reason'][] = ['format', 'optionLike', 'engine', 'missing'];
const CONFLICTS = new Set(['tunnelConflict', 'authConflict', 'authNeedsTls']);

/** Errors that follow from another choice, not from typing in the field, so they show before it is touched. */
export const CLOUD_ERRORS_SHOWN_AT_ONCE: readonly string[] = ['tunnel', 'auth', 'auth.method', 'ssl.mode'];

const blank = (value: string | null | undefined): boolean =>
  value === null || value === undefined || value.trim() === '';
const validPort = (port: number): boolean => Number.isInteger(port) && port >= 1 && port <= 65535;

function accessKeyErrors(
  errors: ValidationErrors,
  owner: AwsOwner,
  aws: { accessKeyId: string | null },
  keyChosen: boolean,
): void {
  if (!keyChosen) return;
  if (blank(aws.accessKeyId)) errors[`${owner}.accessKeyId`] = REQUIRED;
  else if (!ACCESS_KEY_ID.test(aws.accessKeyId ?? ''))
    errors[`${owner}.accessKeyId`] = 'connections.cloud.validation.accessKeyId';
}

/** The cloud tunnel's and sign-in's errors; `keyChosen` says which AWS credentials use an access key. */
export function cloudErrors(draft: FormDraft, keyChosen: Record<AwsOwner, boolean>): ValidationErrors {
  const errors: ValidationErrors = {};
  const { tunnel, auth } = draft;
  if (tunnel?.kind === 'awsSsm') {
    if (blank(tunnel.target)) errors['tunnel.target'] = REQUIRED;
    if (blank(tunnel.remoteHost)) errors['tunnel.remoteHost'] = REQUIRED;
    accessKeyErrors(errors, 'tunnel', tunnel, keyChosen.tunnel);
  } else if (tunnel?.kind === 'kubernetes') {
    if (blank(tunnel.namespace)) errors['tunnel.namespace'] = REQUIRED;
    if (blank(tunnel.resource.name)) errors['tunnel.resource.name'] = REQUIRED;
  }
  if (tunnel && !validPort(tunnel.remotePort)) errors['tunnel.remotePort'] = PORT;

  if (auth?.kind === 'awsRdsIam' || auth?.kind === 'azureEntra') {
    // The token is minted for the connection's user (and, for AWS, its host).
    if (blank(draft.user)) errors['user'] = 'connections.cloud.validation.signInUser';
  }
  if (auth?.kind === 'awsRdsIam' && !sharesAws(draft)) accessKeyErrors(errors, 'auth', auth, keyChosen.auth);
  if (auth?.kind === 'azureEntra' && auth.method === 'clientSecret') {
    if (blank(auth.tenantId)) errors['auth.tenantId'] = REQUIRED;
    if (blank(auth.clientId)) errors['auth.clientId'] = REQUIRED;
    // A connection stores one cloud secret: an SSM tunnel's access key or Entra's client secret, not both.
    if (tunnel?.kind === 'awsSsm' && keyChosen.tunnel)
      errors['auth.method'] = 'connections.cloud.validation.oneSecret';
  }

  const conflict = cloudConflict(draft);
  if (conflict) errors[conflict.field] = `connections.cloud.conflict.${conflict.reason}`;
  return errors;
}

/**
 * The fields an INVALID_INPUT from `connections.save`, `.test`, `.open` or a picker names, as locale keys by draft
 * path: each `cloudField` problem, or a cloud conflict's field. `prefix` goes before a picker's parameter names
 * (`kubeconfig` is `tunnel.kubeconfig`). Empty for any other error.
 */
export function cloudFieldErrors(error: SuiteError, prefix = ''): ValidationErrors {
  if (error.code !== 'INVALID_INPUT') return {};
  const data = error.data ?? {};
  const errors: ValidationErrors = {};
  const reason = data['reason'];
  if (reason === 'cloudField' && Array.isArray(data['problems'])) {
    for (const problem of data['problems'] as unknown[]) {
      const { field, reason: why } = (problem ?? {}) as { field?: unknown; reason?: unknown };
      if (typeof field !== 'string' || !PROBLEMS.includes(why as CloudFieldProblem['reason'])) continue;
      errors[prefix === '' ? field : `${prefix}.${field}`] = `connections.cloud.problem.${String(why)}`;
    }
  } else if (typeof reason === 'string' && CONFLICTS.has(reason) && typeof data['field'] === 'string') {
    errors[data['field']] = `connections.cloud.conflict.${reason}`;
  }
  return errors;
}

const FIELD_OF_TEST_ID: Readonly<Record<string, string>> = {
  'connections.cloud.ssm.target': 'tunnel.target',
  'connections.cloud.ssm.remoteHost': 'tunnel.remoteHost',
  'connections.cloud.ssm.remotePort': 'tunnel.remotePort',
  'connections.cloud.ssm.profile': 'tunnel.profile',
  'connections.cloud.ssm.region': 'tunnel.region',
  'connections.cloud.ssm.accessKeyId': 'tunnel.accessKeyId',
  'connections.cloud.kube.kubeconfig': 'tunnel.kubeconfig',
  'connections.cloud.kube.context': 'tunnel.context',
  'connections.cloud.kube.namespace': 'tunnel.namespace',
  'connections.cloud.kube.target': 'tunnel.resource.name',
  'connections.cloud.kube.targetName': 'tunnel.resource.name',
  'connections.cloud.kube.remotePort': 'tunnel.remotePort',
  'connections.cloud.signIn.profile': 'auth.profile',
  'connections.cloud.signIn.region': 'auth.region',
  'connections.cloud.signIn.accessKeyId': 'auth.accessKeyId',
  'connections.cloud.entra.tenantId': 'auth.tenantId',
  'connections.cloud.entra.clientId': 'auth.clientId',
};

/** The draft path of the cloud control with this test id, or null (validation.ts's fieldKeyOf, for cloud fields). */
export const cloudFieldKeyOf = (testId: string | undefined): string | null =>
  testId === undefined ? null : (FIELD_OF_TEST_ID[testId] ?? null);

/**
 * The form's own guidance for a cloud tool's failure (plan §3.9), by its reason, as a locale key; null for any other
 * error. The core's hint, which names the exact command, shows beside it.
 */
export function cloudGuidance(error: SuiteError | null | undefined): string | null {
  if (!error || (error.code !== 'TOOL_FAILED' && error.code !== 'TOOL_NOT_FOUND')) return null;
  const data = CloudFailureDataSchema.safeParse(error.data);
  if (!data.success) return null;
  const reason = data.data.reason ?? (error.code === 'TOOL_NOT_FOUND' ? 'toolMissing' : null);
  return reason === null ? null : `connections.cloud.reason.${reason}`;
}
