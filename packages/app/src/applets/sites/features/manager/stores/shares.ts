import type { CORE_METHODS, ParamsOf, ResultOf, TUNNEL_TOKEN_KINDS } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { manager, tryCore } from '../composables/context';

// Sharing (local sites Phase 3 plan §3.4): the site the Share dialog is open for, the tools and LAN addresses, and the
// share key of each live share, held in memory only for Copy and the QR code (start and link hand it out; nothing is
// stored). Nothing is shared until the user presses Start. A start that rejects because the user pressed Stop meanwhile
// says nothing. A tunnel token goes to the core once; the store keeps only whether one is set.

type TokenKind = (typeof TUNNEL_TOKEN_KINDS)[number];
type StartParams = ParamsOf<typeof CORE_METHODS, 'sites.shares.start'>;
type ShareTools = ResultOf<typeof CORE_METHODS, 'sites.shares.tools'>;

export const useSharesStore = defineStore('sites.manager.shares', () => {
  /** The site whose Share dialog is open, or null. */
  const dialogFor = shallowRef<string | null>(null);
  const tools = shallowRef<ShareTools | null>(null);
  /** Each live share's key (null when it's off), by site. */
  const secrets = shallowRef<ReadonlyMap<string, string | null>>(new Map());
  const starting = shallowRef<ReadonlySet<string>>(new Set());
  /** Sites the user pressed Stop for while a start was in flight. */
  const stopped = new Set<string>();

  const core = () => manager().core.sites.shares;
  const keep = (siteId: string, secret: string | null | undefined): void => {
    const next = new Map(secrets.value);
    if (secret === undefined) next.delete(siteId);
    else next.set(siteId, secret);
    secrets.value = next;
  };
  const busy = (siteId: string, on: boolean): void => {
    starting.value = new Set([...starting.value].filter((id) => id !== siteId).concat(on ? [siteId] : []));
  };

  async function loadTools(): Promise<void> {
    const found = await tryCore('sites.share.error.tools', () => core().tools({}));
    if (found !== undefined) tools.value = found;
  }

  /** The live share's key, for a share that was started before the dialog opened. */
  async function link(siteId: string): Promise<void> {
    const found = await tryCore('sites.share.error.link', () => core().link({ siteId }));
    if (found !== undefined) keep(siteId, found.url === null ? undefined : found.shareSecret);
  }

  function open(siteId: string, live: boolean): void {
    dialogFor.value = siteId;
    void loadTools();
    if (live && !secrets.value.has(siteId)) void link(siteId);
  }

  async function start(params: StartParams): Promise<void> {
    const { siteId } = params;
    stopped.delete(siteId);
    busy(siteId, true);
    try {
      const started = await tryCore(
        'sites.share.error.start',
        () => core().start(params),
        // Stop raced the start: the share is gone as the user asked, so its start failing says nothing.
        () => stopped.has(siteId),
      );
      if (started !== undefined && !stopped.has(siteId)) keep(siteId, started.shareSecret);
    } finally {
      busy(siteId, false);
    }
  }

  async function stop(siteId: string): Promise<void> {
    stopped.add(siteId);
    keep(siteId, undefined);
    await tryCore('sites.share.error.stop', () => core().stop({ siteId }));
  }

  /** Sends the token once; `null` deletes it. The field that held it is emptied by its component. */
  async function saveToken(kind: TokenKind, token: string | null): Promise<void> {
    const saved = await tryCore('sites.share.error.token', async () => {
      await core().setToken({ kind, token });
      return true;
    });
    if (saved) await loadTools();
  }

  /** Deletes the saved token once the user confirms (UI clarity audit 2, item 1): it can't be shown again. */
  async function deleteToken(kind: TokenKind): Promise<void> {
    const { dialogs, i18n } = manager();
    const confirmed = await dialogs.confirm({
      title: i18n.t('sites.share.token.deleteTitle', { name: i18n.t(`sites.share.token.label.${kind}`) }),
      message: i18n.t('sites.share.token.deleteMessage'),
      confirmLabel: i18n.t('sites.share.token.deleteConfirm'),
      destructive: true,
    });
    if (confirmed) await saveToken(kind, null);
  }

  const close = (): void => {
    dialogFor.value = null;
  };

  return {
    dialogFor,
    tools,
    secrets,
    starting,
    loadTools,
    link,
    open,
    start,
    stop,
    saveToken,
    deleteToken,
    close,
  };
});
