import {
  MCP_BRIDGE_SERVER_LINE_MAX,
  MCP_FINDING_REQUESTS_MAX,
  MCP_SCREENSHOT_MAX_BYTES,
  suiteError,
  type CapturedRequest,
  type McpFinding,
  type McpFindingSummary,
} from '@suite/contracts';

import { secretKey } from '#core/capture/redact';
import type { CoreServices } from '#core/services';
import { redactSecretShapes } from '#core/util/redact';
import { mcpSources } from '../applets';
import { requestForAgent } from '../captured';
import type { BridgeMethodHandler } from '../handlers';
import type { ProjectFinding, ProjectFindings } from '../sources';

// WP 5.18 PR 8 (14.14c, REVIEW-26, plan §3.5.1): review's findings for coding agents, read-only, through what review
// lends the bridge (applets/review/mcp.ts). Only findings of the agent's Project's review sessions; an agent in no
// Project has none. A finding's records, diff and screenshot come only
// when asked for. The records are its own site's (a share's visitors' are other people's, plan Q7), cut for agents
// (captured.ts); the diff is the one stored, whose secret columns already say [redacted]; the screenshot is PNG or
// JPEG of at most 1 MiB. Whatever is asked for, the result fits the bridge's line, which would otherwise close the
// agent's socket: the finding and its diff (at most 1 MB) always, then records oldest first, then the screenshot, each
// while it fits. What was left out is counted, and suite-mcp says so. No finding is posted, removed or changed here.

const PAGE = 20;
/** Room in the bridge's line for the reply's own frame around the result. */
const RESULT_MAX_BYTES = MCP_BRIDGE_SERVER_LINE_MAX - 4096;
const SCREENSHOT_MIMES = ['image/png', 'image/jpeg'] as const;

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

function projectFindings(
  services: Pick<CoreServices, 'store' | 'paths'>,
  projectId: string,
): ProjectFindings {
  const lent = mcpSources().findings;
  if (!lent) throw suiteError('UNSUPPORTED', 'Findings aren’t available in this build');
  return lent(services, projectId);
}

const decodedKey = (pair: string): string => {
  const key = pair.split('=', 1)[0] ?? '';
  try {
    return decodeURIComponent(key.replaceAll('+', ' '));
  } catch {
    return key;
  }
};

/**
 * The finding's page as an agent gets it (review of #435): review kept it with its query values elided; a
 * secret-looking query key, whose value capture redacts, is dropped too, then secret shapes are redacted. The rest is
 * kept as review wrote it.
 */
export function agentUrl(url: string): string {
  const hash = url.indexOf('#');
  const end = hash === -1 ? url.length : hash;
  const query = url.indexOf('?');
  if (query === -1 || query > end) return redactSecretShapes(url);
  const kept = url
    .slice(query + 1, end)
    .split('&')
    .filter((pair) => !secretKey(decodedKey(pair)));
  return redactSecretShapes(
    `${url.slice(0, query)}${kept.length > 0 ? `?${kept.join('&')}` : ''}${url.slice(end)}`,
  );
}

/** One answer for an unknown id, a finding of no Project and one of another Project. */
const notFound = () => suiteError('NOT_FOUND', 'No finding with that id is available to agents');

const ownRequests = ({ requests }: ProjectFinding['finding']): CapturedRequest[] =>
  requests.filter((record) => record.via !== 'share');

/** The fields every answer names a finding by, allow-listed. */
const head = ({ finding, pull, step }: ProjectFinding) => ({
  id: finding.id,
  title: finding.title,
  pull: { number: pull.number, title: pull.title },
  step: step && { title: step.title },
  sha: finding.sha,
  url: finding.url === null ? null : agentUrl(finding.url),
  createdAt: finding.createdAt,
});

const summary = (found: ProjectFinding): McpFindingSummary => ({
  ...head(found),
  counts: { requests: ownRequests(found.finding).length, diffTables: found.finding.diff?.tables.length ?? 0 },
  posted: found.finding.posted.length > 0,
});

export const listFindings: BridgeMethodHandler<'bridge.findings.list'> = (params, { services, client }) => {
  const { project } = client.info;
  if (project === null) return [];
  return projectFindings(services, project.id)
    .list({ pull: params.pull, limit: params.limit ?? PAGE })
    .map(summary);
};

export const getFinding: BridgeMethodHandler<'bridge.findings.get'> = async (
  params,
  { services, client },
) => {
  const { project } = client.info;
  const findings = project && projectFindings(services, project.id);
  const found = findings?.get(params.findingId);
  if (!findings || !found) throw notFound();
  const include = new Set(params.include);
  const { finding } = found;
  const result: McpFinding = {
    finding: { ...head(found), description: finding.description },
    requests: null,
    requestsOmitted: 0,
    diff: include.has('diff') ? finding.diff : null,
    screenshot: null,
  };
  let bytes = jsonBytes(result);
  if (include.has('requests')) {
    const requests: CapturedRequest[] = [];
    for (const record of ownRequests(finding).slice(0, MCP_FINDING_REQUESTS_MAX)) {
      const cut = requestForAgent(record);
      // Its JSON and the comma before the next.
      const size = jsonBytes(cut) + 1;
      if (bytes + size > RESULT_MAX_BYTES) break;
      bytes += size;
      requests.push(cut);
    }
    result.requests = requests;
    result.requestsOmitted = finding.requestsOmitted + finding.requests.length - requests.length;
    bytes = jsonBytes(result);
  }
  if (include.has('screenshot')) {
    const image = await findings.screenshot(finding, {
      maxBytes: MCP_SCREENSHOT_MAX_BYTES,
      mimes: SCREENSHOT_MIMES,
    });
    const screenshot = image && { mime: image.mime, base64: Buffer.from(image.bytes).toString('base64') };
    if (screenshot && bytes + jsonBytes(screenshot) <= RESULT_MAX_BYTES) result.screenshot = screenshot;
  }
  return result;
};
