import {
  suiteError,
  SuiteErrorException,
  type ConfirmationRequired,
  type ConnectionConfig,
  type EngineId,
  type StatementSummary,
} from '@suite/contracts';
import type { SqlDialect } from '@suite/driver-api';
import { classify, dialectOfEngine, splitStatements } from '@suite/sql-tools';

import type { DriverRegistry, SafetyGate, SafetyGateInput } from '#core/services';
import type { AppStore } from '#core/store/types';
import { effectiveLevel } from '../levels';
import type { Protection } from '../protection';
import { reachesOutside } from './functions';
import { applyFloor, decide, requiresTypedName, teamFor, withoutConfirmation } from './rules';
import { createTokenIssuer, statementsDigest } from './tokens';

// The safety gate (spec 01 §4.5, 02 §6.3): every SQL path asks it before running anything. A connection's safe mode
// decides; the team floors of the Project environments it is linked to (suite principles §4.3) only tighten that.

/** Splits and classifies a script; offsets are in `sql`. */
export function summarize(sql: string, dialect: SqlDialect): StatementSummary[] {
  return splitStatements(sql, dialect).map((range, index) => ({
    index,
    sql: range.text,
    start: range.start,
    end: range.end,
    classification: classify(range.text, dialect),
  }));
}

const invalid = (): SuiteErrorException =>
  suiteError('CONFIRMATION_INVALID', 'The confirmation has expired or does not match these statements', {
    hint: 'Review the statements and confirm again.',
  });

/** The dialect for an engine without a driver at hand: sql-tools' one map (libSQL writes SQLite's), else generic. */
export const dialectFromEngine = (config: Pick<ConnectionConfig, 'engine'>): SqlDialect =>
  dialectOfEngine(config.engine);

/** The dialect of an engine's driver; `dialectFromEngine`'s when no driver provides the engine (UNSUPPORTED). */
export function engineDialect(drivers: Pick<DriverRegistry, 'get'>, engine: EngineId): SqlDialect {
  try {
    return drivers.get(engine).createDialect(null).sqlToolsDialect;
  } catch {
    return dialectFromEngine({ engine });
  }
}

/**
 * Origin `ai` (WP 5.17 plan §3.5): a statement that calls a function that reaches files, the network or SQL in a string,
 * or that the tokenizer can't read plainly, gets the reason reachesOutside, which makes it destructive.
 */
function withReachesOutside(
  statements: StatementSummary[],
  dialect: SqlDialect,
  engine: EngineId,
): StatementSummary[] {
  return statements.map((s) =>
    reachesOutside(s.sql, dialect, engine) === null
      ? s
      : {
          ...s,
          classification: {
            ...s.classification,
            destructive: true,
            reasons: [...s.classification.reasons, 'reachesOutside' as const],
          },
        },
  );
}

export function createSafetyGate(deps: {
  store: AppStore;
  /** Team floors; none without it (handler tests with hand-built services). */
  floors?: Pick<Protection, 'floorForConnection'>;
  /** The SQL dialect of a connection's engine; the engine id for the known engines without it. */
  dialectOf?: (config: ConnectionConfig) => SqlDialect;
  now?: () => Date;
}): SafetyGate {
  const { store } = deps;
  const tokens = createTokenIssuer(deps.now ? { now: deps.now } : {});

  const configOf = (connectionId: string): ConnectionConfig => {
    const config = store.connections.get(connectionId);
    if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
    return config;
  };

  /** The level and the rules' decision; throws READ_ONLY_VIOLATION. */
  function evaluate(input: SafetyGateInput) {
    const config = configOf(input.connectionId);
    const settings = store.settings.get();
    const { level } = effectiveLevel(config, settings);
    const dialect = (deps.dialectOf ?? dialectFromEngine)(config);
    const statements =
      input.origin === 'ai' ? withReachesOutside(input.statements, dialect, config.engine) : input.statements;
    const base = decide({
      level,
      origin: input.origin,
      statements,
      dialect,
      ...(input.mcpWrites === true ? { mcpWrites: true } : {}),
    });
    const floors = deps.floors?.floorForConnection(input.connectionId) ?? null;
    const team = floors ? teamFor(floors, statements) : null;
    const floored =
      floors && team
        ? applyFloor({
            decision: base,
            origin: input.origin,
            statements,
            floor: floors.floor,
            team,
          })
        : { decision: base, rung: null, typed: false, raised: false };
    // The caller's floor only turns an allow into a confirmation; origin mcp turns any confirmation into a refusal.
    const decision = withoutConfirmation(
      input.origin,
      floored.decision === 'allow' && input.atLeast === 'confirm' ? 'confirm' : floored.decision,
    );
    if (typeof decision === 'object') throw new SuiteErrorException(decision.reject);
    const binding = {
      connectionId: input.connectionId,
      sessionKey: input.sessionKey,
      level,
      statementsDigest: statementsDigest(statements.map((s) => s.sql)),
      floor: floored.rung,
      purpose: input.purpose ?? 'run',
      paramsDigest: input.paramsDigest ?? '',
    };
    return { config, settings, level, statements, decision, binding, floored, team };
  }

  function confirmationFor(input: SafetyGateInput): ConfirmationRequired | null {
    const { config, settings, level, statements, decision, binding, floored, team } = evaluate(input);
    if (decision === 'allow') return null;
    const typedBySafeMode = requiresTypedName(
      config.environment,
      statements,
      settings['safety.typedConfirmationForProduction'],
    );
    // The team line shows when the floor asked for more than the safe mode did.
    const teamFloor =
      team && floored.rung !== null && (floored.raised || (floored.typed && !typedBySafeMode))
        ? { teamFloor: { ...team, rung: floored.rung } }
        : {};
    return {
      status: 'needsConfirmation',
      token: tokens.issue(binding),
      level,
      environment: config.environment,
      connectionName: config.name,
      statements,
      requireTypedName: typedBySafeMode || floored.typed,
      ...teamFloor,
    };
  }

  return {
    effectiveLevel: (connectionId) => effectiveLevel(configOf(connectionId), store.settings.get()),

    check(input) {
      try {
        const { decision, binding } = evaluate(input);
        if (decision === 'allow') return Promise.resolve({ allowed: true });
        if (input.confirmationToken === undefined) {
          const confirmation = confirmationFor(input);
          return Promise.resolve(confirmation ?? { allowed: true });
        }
        if (!tokens.redeem(input.confirmationToken, binding)) throw invalid();
        return Promise.resolve({ allowed: true });
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },

    confirmationFor,
  };
}
