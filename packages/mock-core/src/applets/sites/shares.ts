import {
  suiteError,
  type CORE_METHODS,
  type ParsedParamsOf,
  type ShareKind,
  type SiteShare,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { installedOf } from './managed';
import { endShare, later, phase3Of } from './phase3-state';
import { approvalContextOf, broadcastChanged, siteRecord, sitesError, siteView } from './store';

// Sharing in the mock (local sites Phase 3 plan §3.4): one running site on the LAN or through a tunnel, never by
// default, always with an expiry. A tool that isn't there, or a tunnel without its token, is a failed share with its
// problem, as the core reports it. The mock keeps no token: only whether one was set. The share key lives beside the
// share, never in its URL, and only start and link hand it out.

const LAN = { name: 'en0', address: '192.168.1.20' };
const NGROK = { binary: '/opt/homebrew/bin/ngrok', version: '3.30.0' };

export function shareTools(mock: MockState) {
  const store = phase3Of(mock);
  const cloudflared = installedOf(mock, 'cloudflared');
  return {
    tools: [
      {
        kind: 'cloudflare' as const,
        binary: cloudflared ? `/mock/runtimes/cloudflared/${cloudflared.version}/cloudflared` : null,
        version: cloudflared?.version ?? null,
        managed: cloudflared !== null,
        hasToken: false,
        tokenNeeded: false,
      },
      {
        kind: 'ngrok' as const,
        ...NGROK,
        managed: false,
        hasToken: store.tokens.has('ngrok'),
        tokenNeeded: true,
      },
      {
        kind: 'expose' as const,
        binary: null,
        version: null,
        managed: false,
        hasToken: store.tokens.has('expose'),
        tokenNeeded: true,
      },
    ],
    addresses: [LAN],
  };
}

/** sites.shares.link: the live share's URL and key, for Copy and the QR code. */
export function shareLink(
  mock: MockState,
  siteId: string,
): { url: string | null; shareSecret: string | null } {
  const store = phase3Of(mock);
  const share = store.shares.get(siteRecord(mock, siteId).id);
  return share?.state === 'on' || share?.state === 'starting'
    ? { url: share.url, shareSecret: store.shareSecrets.get(siteId) ?? null }
    : { url: null, shareSecret: null };
}

/** The public or LAN URL, without the key: the Share dialog appends it from start or link. */
function publicUrl(kind: ShareKind, port: number): string {
  if (kind === 'lan') return `http://${LAN.address}:${port + 4000}/`;
  if (kind === 'cloudflare') return 'https://quiet-river-4821.trycloudflare.com/';
  if (kind === 'ngrok') return 'https://5d3a-81-2-69-142.ngrok-free.app/';
  return 'https://shop-mock.sharedwithexpose.com/';
}

/**
 * sites.shares.start: the tool and its token are checked first, so a share that can't begin fails without asking.
 * Then the deploy rung, at least confirm (Q14): local's deploy rung is allow, and a share must still ask.
 */
export async function startShare(
  mock: MockState,
  params: ParsedParamsOf<typeof CORE_METHODS, 'sites.shares.start'>,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ share: SiteShare; shareSecret: string | null }> {
  const store = phase3Of(mock);
  const record = siteRecord(mock, params.siteId);
  const site = siteView(mock, record);
  const port = Number(site.directUrl?.split(':').at(-1) ?? NaN);
  if (site.directUrl === null || Number.isNaN(port))
    throw sitesError('INVALID_INPUT', `${site.name} has no running web process to share`, 'notSharable');
  const current = store.shares.get(record.id);
  if (current?.state === 'starting' || current?.state === 'on')
    throw suiteError('INVALID_INPUT', `${site.name} is shared already`);
  if (params.kind === 'lan' && params.address !== LAN.address)
    throw suiteError('INVALID_INPUT', 'Pick one of this computer’s private addresses');
  const tool = shareTools(mock).tools.find((candidate) => candidate.kind === params.kind);
  const problem =
    tool && tool.binary === null
      ? 'toolNotFound'
      : tool?.tokenNeeded && !tool.hasToken
        ? 'tokenMissing'
        : null;
  const now = mock.now().getTime();
  const share: SiteShare = {
    kind: params.kind,
    state: problem === null ? 'starting' : 'failed',
    url: null,
    address: params.kind === 'lan' ? LAN.address : null,
    startedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + params.minutes * 60_000).toISOString(),
    requireKey: params.requireKey,
    problem,
    recordingVisitors: params.recordVisitors,
  };
  if (problem === null)
    await requireApproval(
      mock,
      {
        applet: 'sites',
        riskClass: 'deploy',
        target: site.name,
        context: approvalContextOf(record),
        summary: `Share ${site.name} (${params.kind}) for ${params.minutes} minutes`,
      },
      origin,
      signal,
      { atLeast: 'confirm', action: `Share ${site.name}` },
    );
  endShare(mock, record.id);
  store.shares.set(record.id, share);
  broadcastChanged(mock, record.id, 'updated');
  if (problem !== null) return { share, shareSecret: null };
  const shareSecret = params.requireKey ? (await sha256Hex(`${record.id}:${now}`)).slice(0, 32) : null;
  if (shareSecret !== null) store.shareSecrets.set(record.id, shareSecret);
  later(store.timers, mock.scenario.stepMs * 3, () => {
    if (store.shares.get(record.id) !== share) return;
    store.shares.set(record.id, { ...share, state: 'on', url: publicUrl(params.kind, port) });
    broadcastChanged(mock, record.id, 'updated');
  });
  store.shareTimers.set(
    record.id,
    setTimeout(() => endShare(mock, record.id, 'expired'), params.minutes * 60_000),
  );
  return { share, shareSecret };
}

export function setToken(mock: MockState, kind: 'ngrok' | 'expose', token: string | null): void {
  if (token === null) phase3Of(mock).tokens.delete(kind);
  else phase3Of(mock).tokens.add(kind);
}
