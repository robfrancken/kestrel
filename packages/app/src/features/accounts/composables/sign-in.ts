import {
  AccountHostSchema,
  DEFAULT_GITLAB_HOST,
  suiteError,
  toSuiteError,
  type Account,
  type AccountKind,
  type CoreEvents,
  type CoreMethods,
  type DeviceFlow,
  type SuiteError,
} from '@suite/contracts';
import { shallowRef } from 'vue';

import type { CoreClient, DialogService } from '#app/shell/types';

// The sign-in dialog's steps (review design §3.2, §4.1): the device flow, followed through accounts.signIn.changed,
// or a pasted personal access token, for GitHub or (review Phase 3 plan §3.3) GitLab. A host that already has an
// account of the kind is replaced only after the user confirms; one of another kind is the core's to refuse
// (hostKindTaken). The token passes straight to the core and is never kept here after the call.

export type SignInStep =
  | { kind: 'form' }
  | { kind: 'busy' }
  | { kind: 'code'; flow: DeviceFlow; slowDown: boolean }
  | { kind: 'done'; account: Account | null }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'failed'; error: SuiteError };

type SignInChanged = CoreEvents['accounts.signIn.changed'];

export interface SignInDeps {
  core: CoreClient;
  dialogs: Pick<DialogService, 'confirm'>;
  t: (key: string, params?: Record<string, unknown>) => string;
  /** The saved accounts, to ask before one is replaced. */
  accounts: () => readonly Account[];
}

/**
 * A host as the user typed it, or null when it isn't one: trimmed, lowercased, without `https://` or a trailing slash
 * (people paste the address from the browser). Never an IP literal, as the contract requires.
 */
export function normalizeHost(text: string): string | null {
  const host = text
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/+$/, '');
  return AccountHostSchema.safeParse(host).success ? host : null;
}

/** "Keep me signed in only until I quit" starts ticked where the OS can't keep tokens safely (a weak Linux backend). */
export const memoryOnlyByDefault = (
  info: Pick<CoreMethods['app.info']['result'], 'secretStorage'>,
): boolean => info.secretStorage.weak || !info.secretStorage.available;

const reasonOf = (error: SuiteError): unknown =>
  error.code === 'INVALID_INPUT' ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;

const clientIdRequired = (error: SuiteError): boolean => reasonOf(error) === 'clientIdRequired';

/**
 * The dialog's own words for a refusal the core explains by reason: a host another kind of account signs in to, or a
 * GitLab token whose user is a bot (review Phase 3 plan §3.3.2); null for any other, which shows as the core wrote it.
 */
export function refusalKey(error: SuiteError): string | null {
  const reason = reasonOf(error);
  return reason === 'hostKindTaken' || reason === 'botToken' ? `accounts.signIn.refused.${reason}` : null;
}

/**
 * The kind of code host a sign-in to `host` is, when nothing says: the kind of its account, else GitLab for
 * gitlab.com and hosts named gitlab.*, else GitHub.
 */
export function kindOfHost(
  host: string | null,
  accounts: readonly Pick<Account, 'kind' | 'host'>[],
): AccountKind {
  if (host === null) return 'github';
  const known = accounts.find((account) => account.host === host);
  if (known) return known.kind;
  return host === DEFAULT_GITLAB_HOST || host.startsWith('gitlab.') ? 'gitlab' : 'github';
}

export function createSignIn(deps: SignInDeps) {
  const { core, dialogs, t } = deps;
  const step = shallowRef<SignInStep>({ kind: 'form' });
  /** Why the last start or token was refused; shown in the form. */
  const error = shallowRef<SuiteError | null>(null);
  /** The core has no App to sign in with on this host, so the form asks for a client ID. */
  const clientIdNeeded = shallowRef(false);
  let closed = false;
  /** The last event seen: the core says `waiting` before accounts.signIn.start answers. */
  let latest: SignInChanged | null = null;
  /** The event `flowId` already had, if any. A call, so a read after an await isn't narrowed to the `null` set before it. */
  const latestFor = (flowId: string): SignInChanged | null => (latest?.flowId === flowId ? latest : null);

  async function finish(accountId: string | undefined): Promise<void> {
    let account: Account | null = null;
    if (accountId !== undefined)
      account = (await core.accounts.list().catch(() => [])).find((a) => a.id === accountId) ?? null;
    if (!closed) step.value = { kind: 'done', account };
  }

  function follow(flow: DeviceFlow, event: SignInChanged): void {
    switch (event.state) {
      case 'waiting':
        return;
      case 'slowDown':
        step.value = { kind: 'code', flow, slowDown: true };
        return;
      case 'done':
        void finish(event.accountId);
        return;
      case 'denied':
      case 'expired':
        step.value = { kind: event.state };
        return;
      case 'failed':
        step.value = {
          kind: 'failed',
          error: event.error ?? toSuiteError(suiteError('INTERNAL', t('accounts.signIn.failedUnknown'))),
        };
    }
  }

  const off = core.on('accounts.signIn.changed', (event) => {
    latest = event;
    const current = step.value;
    if (!closed && current.kind === 'code' && current.flow.flowId === event.flowId)
      follow(current.flow, event);
  });

  /**
   * True when nothing of `kind` is signed in to `host` yet, or the user agreed to replace it. The step is busy from
   * before the confirm, so a double press asks, and signs in, once; Cancel puts the form back as it was.
   */
  async function confirmReplace(kind: AccountKind, host: string): Promise<boolean> {
    if (step.value.kind === 'busy') return false;
    const existing = deps.accounts().find((a) => a.kind === kind && a.host === host);
    if (!existing) return true;
    step.value = { kind: 'busy' };
    const ok = await dialogs.confirm({
      title: t('accounts.replace.title', { host }),
      message: t('accounts.replace.message', { host, login: existing.login }),
      confirmLabel: t('accounts.replace.confirm'),
    });
    if (!ok) step.value = { kind: 'form' };
    return ok;
  }

  function refused(cause: unknown): void {
    const refusal = toSuiteError(cause);
    if (clientIdRequired(refusal)) clientIdNeeded.value = true;
    error.value = refusal;
    step.value = { kind: 'form' };
  }

  async function startDeviceFlow(options: {
    kind: AccountKind;
    host: string;
    clientId: string | null;
    memoryOnly: boolean;
  }): Promise<void> {
    if (!(await confirmReplace(options.kind, options.host))) return;
    step.value = { kind: 'busy' };
    error.value = null;
    latest = null;
    try {
      const flow = await core.accounts.signIn.start({
        kind: options.kind,
        host: options.host,
        ...(options.clientId === null ? {} : { clientId: options.clientId }),
        memoryOnly: options.memoryOnly,
      });
      if (closed) return void core.accounts.signIn.cancel({ flowId: flow.flowId }).catch(() => undefined);
      step.value = { kind: 'code', flow, slowDown: false };
      const early = latestFor(flow.flowId);
      if (early) follow(flow, early);
    } catch (cause) {
      refused(cause);
    }
  }

  async function addToken(options: {
    kind: AccountKind;
    host: string;
    token: string;
    memoryOnly: boolean;
  }): Promise<void> {
    if (!(await confirmReplace(options.kind, options.host))) return;
    step.value = { kind: 'busy' };
    error.value = null;
    try {
      const account = await core.accounts.addToken({
        kind: options.kind,
        host: options.host,
        token: options.token,
        memoryOnly: options.memoryOnly,
      });
      if (!closed) step.value = { kind: 'done', account };
    } catch (cause) {
      refused(cause);
    }
  }

  /** Back to the form after a denied, expired or failed sign-in. */
  function retry(): void {
    error.value = null;
    step.value = { kind: 'form' };
  }

  /** The dialog closed: a flow still waiting for the code is cancelled (it may have ended meanwhile). */
  function close(): void {
    if (closed) return;
    closed = true;
    off();
    const current = step.value;
    if (current.kind === 'code')
      void core.accounts.signIn.cancel({ flowId: current.flow.flowId }).catch(() => undefined);
  }

  return { step, error, clientIdNeeded, startDeviceFlow, addToken, retry, close };
}

/**
 * The dialog's text for `kind`: GitLab's own words where they differ (accounts.signInGitLab), GitHub's otherwise.
 */
export function signInText(
  i18n: { t: (key: string, params?: Record<string, unknown>) => string; te: (key: string) => boolean },
  kind: AccountKind,
): (key: string, params?: Record<string, unknown>) => string {
  return (key, params) => {
    const own = `accounts.signInGitLab.${key}`;
    const chosen = kind === 'gitlab' && i18n.te(own) ? own : `accounts.signIn.${key}`;
    return params ? i18n.t(chosen, params) : i18n.t(chosen);
  };
}
