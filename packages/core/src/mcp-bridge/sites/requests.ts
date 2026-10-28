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
import { requestForAgent } from '../captured';
import { BRIDGE_RESULT_MAX_BYTES, type BridgeMethodHandler } from '../handlers';
import type { ProjectRef } from '../scope';

// WP 5.18 PR 9 (MCP-8, plan §3.5.2): a site's captured requests for coding agents, read-only, through the capture
// service (core's own, not an applet's). Only the sites linked to the agent's Project, branch sites among them; an agent
// in no Project has none. A share's visitors' requests are other people's, so both calls leave them out (Q7). Records
// were redacted on the way in (capture §5.1) and are checked against the contract as they leave capture; nothing is
// redacted again here. `get` cuts a record for agents (captured.ts), then further until it fits the bridge's line,
// which would otherwise close the agent's socket. Nothing is cleared, exported or changed.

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

/** The capture store's cursor for a page that ends at `last`: `<started_at ms>:<request id>`. */
const cursorAt = (last: CapturedRequestSummary): string => `${Date.parse(last.startedAt)}:${last.requestId}`;

/**
 * One page across the Project's sites, as capture's own list pages one site: hiding assets, newest first. Each site
 * gives its first `limit` after the cursor, and the page is the newest `limit` of them all, so no site's next record
 * can be newer than the page's last. A visitor's record holds its place there and is then left out (Q7), so a page can
 * hold fewer than `limit`; `next` still says where the next one starts.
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
  const capture = captureService(services);
  const pages = await Promise.all(
    sites.map((site) =>
      capture.list({
        siteId: site.id,
        filter: { hideAssets: true, ...(params.status === undefined ? {} : { status: params.status }) },
        ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
        limit,
      }),
    ),
  );
  const merged = pages.flatMap((page) => page.items).sort(newestFirst);
  // A page ends at its last own record, if it has one: only a page of visitors' records alone gets a cursor naming one.
  const window = merged.slice(0, limit);
  const own = window.findLastIndex((item) => item.via !== 'share');
  const end = own === -1 ? window.length : own + 1;
  const last = window[end - 1];
  const more = merged.length > end || pages.some((page) => page.next !== null);
  return {
    items: window.slice(0, end).filter((item) => item.via !== 'share'),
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
