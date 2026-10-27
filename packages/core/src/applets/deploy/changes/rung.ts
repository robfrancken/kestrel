import {
  isSameMachine,
  stricterRung,
  type ApprovalContext,
  type DeployRungInfo,
  type RiskClass,
  type Server,
} from '@suite/contracts';

import type { Protection } from '#core/runtime/protection';
import type { AppStore } from '#core/store/types';

// The rung a Server change asks at (deploy Phase 2 plan §3.1 step 5): its class's, for its Project environment, else
// for the Server's own tag. Several saved records can reach one machine (deploy Phase 3 plan §3.6), so a Server-level
// change takes the strictest of their tags (review of #318): a second record tagged `development` can't lower it.

export interface RungDeps {
  protection: Pick<Protection, 'effective'>;
  store: Pick<AppStore, 'servers'>;
}

export async function rungFor(
  protection: Pick<Protection, 'effective'>,
  context: ApprovalContext,
  riskClass: RiskClass,
): Promise<DeployRungInfo> {
  const policy = await protection.effective('tag' in context ? { tag: context.tag } : context);
  const source = policy.sources[riskClass];
  return { rung: policy.rungs[riskClass], source, team: source === 'team' ? policy.team : null };
}

/**
 * A Server-level change's context and rung: the tag, among the Server's and every other saved record of the same
 * machine, whose rung for `riskClass` is the strictest (the Server's own on a tie), under the Server's own name.
 */
export async function serverContext(
  deps: RungDeps,
  server: Server,
  riskClass: RiskClass,
): Promise<{ context: ApprovalContext; rung: DeployRungInfo }> {
  const tags = new Set([
    server.environment,
    ...deps.store.servers
      .list()
      .filter((other) => other.id !== server.id && isSameMachine(server, other))
      .map((other) => other.environment),
  ]);
  let best: { context: ApprovalContext; rung: DeployRungInfo } | null = null;
  for (const tag of tags) {
    const context: ApprovalContext = { tag, name: server.name };
    const rung = await rungFor(deps.protection, context, riskClass);
    if (best === null || stricterRung(best.rung.rung, rung.rung) !== best.rung.rung) best = { context, rung };
  }
  return best!;
}
