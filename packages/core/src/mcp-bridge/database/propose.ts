import { randomBytes } from 'node:crypto';

import { withBrand } from '@suite/brand';
import {
  CONNECTION_PROPOSAL_TEXT_MAX,
  CONNECTION_PROPOSAL_TTL_MS,
  CONNECTION_PROPOSALS_MAX,
  CONNECTION_PROPOSALS_PER_CLIENT_MAX,
  suiteError,
  type ConnectionDraft,
  type ConnectionLink,
  type ConnectionProposal,
  type EngineId,
  type McpBridgeMethods,
  type McpClientInfo,
} from '@suite/contracts';

import { emptyDraft } from '#core/importers/common';
import { engineUsesFile } from '#core/runtime/connection-files';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import { refusal, type BridgeMethodHandler } from '../handlers';

// 2.84.0 (briefs/add-db-from-env-and-mcp.md, PR 3): a connection an agent proposes. The core holds it in memory only,
// its password with it, until the user saves it (connections.save with `passwordFrom: { kind: 'proposal' }`), dismisses
// it, or CONNECTION_PROPOSAL_TTL_MS passes. A window lists it with no secret; nothing is saved or connected here. A
// URL goes through its engine's own parser, and only its host, port, database, user and password are taken, as B7
// takes them from `.env`: never its options, socket, TLS files, or anything that runs. A database file can't be
// proposed. No password reaches a window, a log, the activity log or an error message.

type ProposeParams = McpBridgeMethods['bridge.proposeConnection']['params'];
type ProjectRef = McpClientInfo['project'];

interface Held {
  proposal: ConnectionProposal;
  password: string | null;
  timer: ReturnType<typeof setTimeout>;
}

/** Each core's proposals, oldest first, keyed by its services. Their timers don't keep a process alive. */
const held = new WeakMap<object, Map<string, Held>>();

function proposalsOf(services: object): Map<string, Held> {
  let proposals = held.get(services);
  if (!proposals) {
    proposals = new Map();
    held.set(services, proposals);
  }
  return proposals;
}

const invalid = (message: string) => suiteError('INVALID_INPUT', message);
// eslint-disable-next-line no-control-regex -- control characters are what it finds
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A value from the URL as a field takes it; a decoded one that doesn't fit is refused, and never quoted. */
function fits(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw.length > CONNECTION_PROPOSAL_TEXT_MAX || CONTROL.test(raw))
    throw invalid('A value in the URL is too long or holds a control character');
  return raw;
}

/** The engine and the URL's fields, read with the engine's own parser; its message can quote the password, so never. */
function fromUrl(
  services: Pick<CoreServices, 'drivers'>,
  url: string,
  named: EngineId | undefined,
): { engine: EngineId; draft: Partial<ConnectionDraft> } {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  const engine =
    named ??
    services.drivers.list().find((driver) => scheme !== undefined && driver.urlSchemes.includes(scheme))
      ?.engine;
  if (engine === undefined) throw invalid('That is not a database URL this app can read');
  if (!services.drivers.list().some((driver) => driver.engine === engine))
    throw invalid('No driver for that engine');
  try {
    return { engine, draft: services.drivers.get(engine).parseUrl(url).draft };
  } catch {
    throw invalid(`That ${engine} URL can't be read`);
  }
}

/** The Project's Local environment, else its first development or testing one; none for production or staging. */
function linkOf(services: Pick<CoreServices, 'store'>, project: ProjectRef): ConnectionLink | null {
  if (project === null) return null;
  const environments = services.store.projects.get(project.id)?.data.environments ?? [];
  const environment =
    environments.find((candidate) => candidate.tag === 'local') ??
    environments.find((candidate) => candidate.tag === 'development' || candidate.tag === 'testing');
  return environment
    ? { projectId: project.id, environmentKey: environment.key, tag: environment.tag }
    : null;
}

/** The proposal, built and checked: INVALID_INPUT for one that can't be, `tooManyProposals` past the caps. */
export function proposeFor(
  services: CoreServices,
  { client, project, params }: { client: string; project: ProjectRef; params: ProposeParams },
): { proposalId: string; proposal: ConnectionProposal } {
  const parsed = params.url === undefined ? null : fromUrl(services, params.url, params.engine);
  const engine = parsed?.engine ?? params.engine;
  if (engine === undefined || !services.drivers.list().some((driver) => driver.engine === engine))
    throw invalid('No driver for that engine');
  if (engineUsesFile(services.drivers, engine))
    throw invalid('A database file can’t be proposed: the user opens it in the app');

  const url = parsed?.draft;
  const port = params.port ?? url?.port ?? null;
  if (port !== null && !(Number.isInteger(port) && port >= 1 && port <= 65535))
    throw invalid('The URL’s port is out of range');
  const host = params.host ?? fits(url?.host);
  const database = params.database ?? fits(url?.database);
  const user = params.username ?? fits(url?.user);
  const password = params.password ?? fits(url?.secrets?.dbPassword);

  const proposals = proposalsOf(services);
  const waiting = [...proposals.values()];
  if (
    waiting.length >= CONNECTION_PROPOSALS_MAX ||
    waiting.filter((other) => other.proposal.client === client).length >= CONNECTION_PROPOSALS_PER_CLIENT_MAX
  )
    throw refusal(
      'tooManyProposals',
      'Too many suggested connections are waiting',
      'Ask the user to review the ones waiting in Databases first',
    );

  const link = linkOf(services, project);
  const id = `prop_${randomBytes(12).toString('base64url')}`;
  const proposal: ConnectionProposal = {
    id,
    client,
    createdAt: new Date().toISOString(),
    draft: {
      ...emptyDraft(params.name ?? database ?? host ?? engine, engine),
      host,
      port,
      database,
      user,
      ...(link ? { environment: link.tag } : {}),
    },
    hasPassword: password !== null,
    link,
  };
  const timer = setTimeout(() => endProposal(services, id), CONNECTION_PROPOSAL_TTL_MS);
  timer.unref?.();
  proposals.set(id, { proposal, password, timer });
  services.events.broadcast('connections.proposals.changed', {});
  notify(services, proposal);
  return { proposalId: id, proposal };
}

/** "claude-code suggested a database", with where it points: names the core holds anyway, never the password. */
function notify(services: CoreServices, { client, draft, link }: ConnectionProposal): void {
  const where = `${draft.user ? `${draft.user}@` : ''}${draft.host ?? ''}${draft.port === null ? '' : `:${draft.port}`}`;
  runtimeInternals(services).notifications.post({
    applet: 'database',
    level: 'info',
    title: `${client} suggested a database`,
    body: withBrand(
      `${draft.engine} · ${where}${draft.database ? `/${draft.database}` : ''}. Review it in {applet.database}.`,
    ),
    link: null,
    projectId: link?.projectId ?? null,
    environmentKey: link?.environmentKey ?? null,
  });
}

/** bridge.proposeConnection: held for the user to review; the activity log names it by the connection's name. */
export const proposeConnection: BridgeMethodHandler<'bridge.proposeConnection'> = (
  params,
  { services, client, target },
) => {
  const { proposalId, proposal } = proposeFor(services, {
    client: client.info.name,
    project: client.info.project,
    params,
  });
  target(proposal.draft.name);
  return { proposalId };
};

/** connections.proposals.list: newest first, no secret. */
export function listProposals(services: Pick<CoreServices, 'events'>): ConnectionProposal[] {
  return [...proposalsOf(services).values()].reverse().map(({ proposal }) => structuredClone(proposal));
}

/** Ends a proposal (dismissed, saved or expired); one that's gone already does nothing. */
export function endProposal(services: Pick<CoreServices, 'events'>, id: string): void {
  const proposals = proposalsOf(services);
  const ended = proposals.get(id);
  if (!ended) return;
  clearTimeout(ended.timer);
  proposals.delete(id);
  services.events.broadcast('connections.proposals.changed', {});
}

/** The password a proposal holds, for a save or test: INVALID_INPUT `proposalGone` once it's gone, or has none. */
export function proposalPassword(services: Pick<CoreServices, 'store'>, id: string): string {
  const password = proposalsOf(services).get(id)?.password ?? null;
  if (password === null)
    throw suiteError('INVALID_INPUT', 'That suggestion is gone: type the password', {
      data: { reason: 'proposalGone' },
    });
  return password;
}
