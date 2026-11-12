import {
  ConnectionErrorDataSchema,
  isSuiteError,
  ServerInUseDataSchema,
  SUITE_ERROR_CODES,
  ToolNotFoundDataSchema,
  TRANSFER_TOOLS,
  type SuiteError,
} from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';
import { formatDateTime } from './dates';

// What to do about an error (UI clarity audit, third pass). The core's message says what happened; its hint, when it
// gives one, knows the exact fix. Without a hint, the shell's catalog words a next step per code
// (shell.error.next.<code>), and a few codes name a value from their data (shell.error.named.<code>). Only fields
// the contracts define and that never hold a secret are named: a host and port, a tool, a project, a time. Each is
// read through its contract schema (02 §5.az), so a value of another shape gets the generic step.

type I18n = Pick<FeatureContext['i18n'], 't'>;
type Named = (data: Record<string, unknown>, i18n: I18n) => Record<string, string> | null;

const KNOWN: ReadonlySet<string> = new Set(SUITE_ERROR_CODES);

/** `host:port`, with an IPv6 address in brackets; null without both. */
const address: Named = (data) => {
  const { host, port } = ConnectionErrorDataSchema.safeParse(data).data ?? {};
  if (host === undefined || port === undefined) return null;
  return { address: `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}` };
};

/** The values a code's named step needs, read from its data; null when one is missing, for the generic step. */
const NAMED: Partial<Record<string, Named>> = {
  ACCOUNT_REQUIRED: ({ host }) => (typeof host === 'string' && host !== '' ? { host } : null),
  RATE_LIMITED: ({ resetAt }) =>
    typeof resetAt === 'string' && Number.isFinite(Date.parse(resetAt))
      ? { time: formatDateTime(resetAt) }
      : null,
  CONNECTION_REFUSED: address,
  CONNECTION_TIMEOUT: address,
  SSH_CONNECT_FAILED: address,
  TOOL_NOT_FOUND: (data, i18n) => {
    const tool = ToolNotFoundDataSchema.safeParse(data).data?.tool;
    return tool === undefined ? null : { tool: i18n.t(`shell.error.tools.${tool}`) };
  },
  SERVER_IN_USE: (data) => {
    const names = [
      ...new Set(
        ServerInUseDataSchema.safeParse(data).data?.uses.map((use) =>
          use.kind === 'projectLink' ? use.projectName : use.connectionName,
        ),
      ),
    ];
    return names.length === 0 ? null : { uses: names.join(', ') };
  },
};

/**
 * What the user can do about `error`: the core's hint, else the step for its code, else the generic step. A refusal
 * the core classified (a `reason` in its data) gets none: its message already says it precisely, and a step for the
 * whole code could mislead ("Check the values you entered" for a tool that isn't installed).
 */
export function nextStep(error: SuiteError, i18n: I18n): string | null {
  if (error.hint) return error.hint;
  if (typeof error.data?.['reason'] === 'string') return null;
  if (!KNOWN.has(error.code)) return i18n.t('shell.error.next.unknown');
  const values = NAMED[error.code]?.(error.data ?? {}, i18n);
  return values
    ? i18n.t(`shell.error.named.${error.code}`, values)
    : i18n.t(`shell.error.next.${error.code}`);
}

/** One line for a toast: what happened, then what to do. An Error that isn't a SuiteError keeps its message alone. */
export function errorText(error: SuiteError | Error, i18n: I18n): string {
  const step = isSuiteError(error) ? nextStep(error, i18n) : null;
  return step ? `${error.message} ${step}` : error.message;
}

const TRANSFER: ReadonlySet<string> = new Set(TRANSFER_TOOLS);

/**
 * The Settings section where the user sets a missing tool's path, for ErrorBlock's button; null when no setting holds
 * it. Only the transfer tools have one today (`transfer.toolPaths`): no tool has an install command yet.
 */
export function toolSettingsSection(error: SuiteError): string | null {
  if (error.code !== 'TOOL_NOT_FOUND') return null;
  const tool = ToolNotFoundDataSchema.safeParse(error.data ?? {}).data?.tool;
  return tool !== undefined && TRANSFER.has(tool) ? 'transfer' : null;
}
