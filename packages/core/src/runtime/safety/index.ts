import {
  suiteError,
  SuiteErrorException,
  type ConfirmationRequired,
  type ConnectionConfig,
  type StatementSummary,
} from '@suite/contracts';
import type { SqlDialect } from '@suite/driver-api';
import { classify, splitStatements } from '@suite/sql-tools';

import type { SafetyGate } from '#core/services';
import type { AppStore } from '#core/store/types';
import { effectiveLevel } from '../levels';
import { decide, requiresTypedName } from './rules';
import { createTokenIssuer, statementsDigest } from './tokens';

// The safety gate (spec 01 §4.5, 02 §6.3): every SQL path asks it before running anything.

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

export function createSafetyGate(deps: { store: AppStore; now?: () => Date }): SafetyGate {
  const { store } = deps;
  const tokens = createTokenIssuer(deps.now ? { now: deps.now } : {});

  const configOf = (connectionId: string): ConnectionConfig => {
    const config = store.connections.get(connectionId);
    if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
    return config;
  };

  type Input = Parameters<SafetyGate['confirmationFor']>[0];

  /** The level and the rules' decision; throws READ_ONLY_VIOLATION. */
  function evaluate(input: Input) {
    const config = configOf(input.connectionId);
    const settings = store.settings.get();
    const { level } = effectiveLevel(config, settings);
    const decision = decide({ level, origin: input.origin, statements: input.statements });
    if (typeof decision === 'object') throw new SuiteErrorException(decision.reject);
    const binding = {
      connectionId: input.connectionId,
      sessionKey: input.sessionKey,
      level,
      statementsDigest: statementsDigest(input.statements.map((s) => s.sql)),
    };
    return { config, settings, level, decision, binding };
  }

  function confirmationFor(input: Input): ConfirmationRequired | null {
    const { config, settings, level, decision, binding } = evaluate(input);
    if (decision === 'allow') return null;
    return {
      status: 'needsConfirmation',
      token: tokens.issue(binding),
      level,
      environment: config.environment,
      connectionName: config.name,
      statements: input.statements,
      requireTypedName: requiresTypedName(
        config.environment,
        input.statements,
        settings['safety.typedConfirmationForProduction'],
      ),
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
