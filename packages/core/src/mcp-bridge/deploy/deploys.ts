import type { McpDeploy } from '@suite/contracts';

import type { StoredDeployRun } from '#core/store/types';
import { redactSecretShapes } from '#core/util/redact';
import type { BridgeMethodHandler } from '../handlers';

// WP 5.18 PR 10 (MCP-8, plan §3.5.3, Q8): a Project's deploy history for coding agents, read-only, from this
// computer's store of deploy runs (core's own, not deploy's service, which would start its watchers). Records only: no
// call reads a log or opens a session to a Server, and no Server path, Server name, failed step's output or error
// text leaves, since a Server wrote them. Only the agent's Project's runs: another Project's environment, and one
// nobody has, read as an environment with no deploys, and an agent in no Project has none. The commit subject came
// from the Server's checkout, so its secret shapes are redacted; suite-mcp puts it all inside the envelope.

const PAGE = 10;

/** The fields an agent gets, allow-listed (McpDeploySchema). */
const deployForAgent = ({ run }: StoredDeployRun): McpDeploy => ({
  deployId: run.deployId,
  environmentKey: run.environmentKey,
  kind: run.kind,
  state: run.state,
  branch: run.branch,
  sha: run.sha,
  commitSubject: run.commitSubject === null ? null : redactSecretShapes(run.commitSubject),
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  failedStep: run.failedStep,
  revertedTo: run.revertedTo,
  serverCount: run.serverCount,
  partial: run.partial,
});

export const listDeploys: BridgeMethodHandler<'bridge.deploys.list'> = (
  { environmentKey, limit },
  { services, client, target },
) => {
  if (environmentKey !== undefined) target(environmentKey);
  const project = client.info.project;
  if (project === null) return [];
  const page = services.store.deployRuns.list(project.id, {
    ...(environmentKey === undefined ? {} : { environmentKey }),
    limit: limit ?? PAGE,
  });
  return (page?.runs ?? []).map(deployForAgent);
};
