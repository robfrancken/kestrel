import {
  AccountHostSchema,
  suiteError,
  toSuiteError,
  type Account,
  type CoreEvents,
  type CoreMethods,
  type DeviceFlow,
  type SuiteError,
} from '@suite/contracts';
import { shallowRef } from 'vue';

import type { CoreClient, DialogService } from '#app/shell/types';

// The sign-in dialog's steps (review design §3.2, §4.1): the device flow, followed through accounts.signIn.changed,
// or a pasted personal access token. A host that already has an account is replaced only after the user confirms.
// The token passes straight to the core and is never kept here after the call.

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

const clientIdRequired = (error: SuiteError): boolean =>
  error.code === 'INVALID_INPUT' &&
  (error.data as { reason?: unknown } | undefined)?.reason === 'clientIdRequired';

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

  /** True when nothing is signed in to `host` yet, or the user agreed to replace it. */
  async function confirmReplace(host: string): Promise<boolean> {
    const existing = deps.accounts().find((a) => a.kind === 'github' && a.host === host);
    if (!existing) return true;
    return dialogs.confirm({
      title: t('accounts.replace.title', { host }),
      message: t('accounts.replace.message', { host, login: existing.login }),
      confirmLabel: t('accounts.replace.confirm'),
    });
  }

  function refused(cause: unknown): void {
    const refusal = toSuiteError(cause);
    if (clientIdRequired(refusal)) clientIdNeeded.value = true;
    error.value = refusal;
    step.value = { kind: 'form' };
  }

  async function startDeviceFlow(options: {
    host: string;
    clientId: string | null;
    memoryOnly: boolean;
  }): Promise<void> {
    if (!(await confirmReplace(options.host))) return;
    step.value = { kind: 'busy' };
    error.value = null;
    latest = null;
    try {
      const flow = await core.accounts.signIn.start({
        kind: 'github',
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

  async function addToken(options: { host: string; token: string; memoryOnly: boolean }): Promise<void> {
    if (!(await confirmReplace(options.host))) return;
    step.value = { kind: 'busy' };
    error.value = null;
    try {
      const account = await core.accounts.addToken({
        kind: 'github',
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
