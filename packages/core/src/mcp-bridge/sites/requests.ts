import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import {
  isSuiteError,
  suiteError,
  type CapturedRequest,
  type CapturedRequestSummary,
} from '@suite/contracts';

import { captureService } from '#core/capture/service';
import type { CoreServices } from '#core/services';
import type { SiteRecord } from '#core/store/types';
import { jsonBytes } from '#core/util/utf8';
import { agentPath, requestForAgent } from '../captured';
import { BRIDGE_RESULT_MAX_BYTES, type BridgeMethodHandler } from '../handlers';
import type { ProjectRef } from '../scope';

// WP 5.18 PR 9 (MCP-8, plan §3.5.2): a site's captured requests for coding agents, read-only, through the capture
// service (core's own, not an applet's). Only the sites linked to the agent's Project, branch sites among them; an agent
// in no Project has none. A share's visitors' requests are other people's, so both calls leave them out (Q7), and no
// cursor names one (cursors are sealed). Records were redacted on the way in (capture §5.1) and are checked against the
// contract as they leave capture; only the path is redacted again (captured.ts). `get` cuts a record for agents, then
// further until it fits the bridge's line, which would otherwise close the agent's socket. Nothing is cleared, exported
// or changed.

const PAGE = 20;
/** What `get` cuts, in this order, when a record doesn't fit: mail first, the largest and least use to code. */
const CUT_ORDER = ['mail', 'queries', 'logs', 'exceptions', 'jobs'] as const;

const projectSites = (services: CoreServices, project: ProjectRef): SiteRecord[] =>
  project === null ? [] : services.store.sites.list().filter((site) => site.projectId === project.id);

/** One answer for an unknown site, one of no Project and one of another Project. */
const noSite = () => suiteError('NOT_FOUND', 'No site with that id is available to agents');
/** One answer for an unknown request, a visitor's and one of a site the agent can't see. */
const noRequest = () => suiteError('NOT_FOUND', 'No captured request with that id is available to agents');

/** The capture store's order: newest first, then the larger id. */
const newestFirst = (a: CapturedRequestSummary, b: CapturedRequestSummary): number =>
  Date.parse(b.startedAt) - Date.parse(a.startedAt) ||
  (a.requestId < b.requestId ? 1 : a.requestId > b.requestId ? -1 : 0);

/**
 * Cursors are sealed with a key of this process, so none names a record or when it was made: a page can end on a
 * share visitor's record (review of #440). One from another run of the core, or made by hand, doesn't open.
 */
const CURSOR_KEY = randomBytes(32);
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The capture store's cursor for a page that ends at `last` (`<started_at ms>:<request id>`), sealed. */
function cursorAt(last: CapturedRequestSummary): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', CURSOR_KEY, iv);
  const sealed = Buffer.concat([
    cipher.update(`${Date.parse(last.startedAt)}:${last.requestId}`),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

/** The capture store's cursor in `cursor`; INVALID_INPUT for one this process didn't seal. */
function positionOf(cursor: string): string {
  const bytes = Buffer.from(cursor, 'base64url');
  try {
    const decipher = createDecipheriv('aes-256-gcm', CURSOR_KEY, bytes.subarray(0, IV_BYTES));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString();
  } catch {
    throw suiteError('INVALID_INPUT', 'That cursor is no longer valid: list again from the first page');
  }
}

/**
 * One page across the Project's sites, as capture's own list pages one site: hiding assets, newest first. Each site
 * gives its first `limit` after the cursor, and the page is the newest `limit` of them all, so no site's next record
 * can be newer than the page's last. A visitor's record holds its place there and is then left out (Q7), so a page can
 * hold fewer than `limit`, even none; `next` still says where the next one starts.
 */
export const listRequests: BridgeMethodHandler<'bridge.requests.list'> = async (
  params,
  { services, client, target },
) => {
  let sites = projectSites(services, client.info.project);
  if (params.siteId !== undefined) {
    sites = sites.filter((site) => site.id === params.siteId);
    if (sites.length === 0) throw noSite();
    target(sites[0]!.name);
  }
  const limit = params.limit ?? PAGE;
  const cursor = params.cursor === undefined ? undefined : positionOf(params.cursor);
  const capture = captureService(services);
  const pages = await Promise.all(
    sites.map((site) =>
      capture.list({
        siteId: site.id,
        filter: { hideAssets: true, ...(params.status === undefined ? {} : { status: params.status }) },
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      }),
    ),
  );
  const merged = pages.flatMap((page) => page.items).sort(newestFirst);
  const window = merged.slice(0, limit);
  const last = window.at(-1);
  const more = merged.length > limit || pages.some((page) => page.next !== null);
  return {
    items: window
      .filter((item) => item.via !== 'share')
      .map((item) => ({ ...item, path: agentPath(item.path) })),
    next: more && last !== undefined ? cursorAt(last) : null,
    dropped: pages.reduce((sum, page) => sum + page.dropped, 0),
  };
};

/** `record` with the list `key` cut to its first `count`, flagged where the contract has a flag for it. */
function withFewer(record: CapturedRequest, key: (typeof CUT_ORDER)[number], count: number): CapturedRequest {
  const truncated =
    key === 'queries' || key === 'logs' ? { ...record.truncated, [key]: true } : record.truncated;
  return { ...record, [key]: record[key].slice(0, count), truncated };
}

/**
 * `record` cut for agents, then halved list by list in CUT_ORDER until it fits the bridge's line. `counts` keeps the
 * whole numbers. A record that still doesn't fit (headers and query fields alone near 2 MiB) is refused, not cut.
 */
function fitted(record: CapturedRequest): CapturedRequest {
  let fit = requestForAgent(record);
  for (const key of CUT_ORDER)
    while (jsonBytes(fit) > BRIDGE_RESULT_MAX_BYTES && fit[key].length > 0)
      fit = withFewer(fit, key, Math.floor(fit[key].length / 2));
  if (jsonBytes(fit) > BRIDGE_RESULT_MAX_BYTES)
    throw suiteError('UNSUPPORTED', 'This captured request is too large to send to an agent');
  return fit;
}

export const getRequest: BridgeMethodHandler<'bridge.requests.get'> = async (
  { requestId },
  { services, client, target },
) => {
  const record = await captureService(services)
    .get(requestId)
    .catch((error: unknown) => {
      if (isSuiteError(error) && error.code === 'NOT_FOUND') return null;
      throw error;
    });
  const site =
    record && projectSites(services, client.info.project).find((each) => each.id === record.siteId);
  if (!record || !site || record.via === 'share') throw noRequest();
  target(site.name);
  return fitted(record);
};
