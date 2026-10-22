import type { ParameterStyle, QueryParams } from '@suite/contracts';
import { findParameters, type FoundParameter, type SqlDialect } from '@suite/sql-tools';

import { PARAMS_PROMPT_MAX, paramFields } from './fields';
import type { ParamMemory } from './memory';
import type { ParamsPrompt } from './prompt';
import { toParamValue, type ParamDraft } from './values';

// A tab's parameters (WP 5.13, plan §2.3): before every run whose text has parameters, the values dialog asks for
// them, prefilled from the tab's memory; Run sends them typed as query.run's params and remembers them.

export interface TabParams {
  readonly memory: ParamMemory;
  /** The parameters of `sql` in the enabled styles (query.parameterStyles). */
  find(sql: string): FoundParameter[];
  /** For the run flow: undefined without parameters, null when the user cancelled, else the values by key. */
  ask(sql: string): Promise<QueryParams | null | undefined>;
}

export interface TabParamsDeps {
  prompt: ParamsPrompt;
  memory: ParamMemory;
  styles(): readonly ParameterStyle[];
  dialect(): SqlDialect;
  /** The error a run fails with when its text has more than PARAMS_PROMPT_MAX distinct parameters. */
  tooMany(count: number): Error;
}

/** The drafts as query.run's params. The dialog lets Run through only when every draft is valid. */
function valuesOf(drafts: Record<string, ParamDraft>): QueryParams {
  const values: QueryParams = {};
  for (const [key, draft] of Object.entries(drafts)) {
    const result = toParamValue(draft);
    if ('value' in result) values[key] = result.value;
  }
  return values;
}

export function createTabParams(deps: TabParamsDeps): TabParams {
  const find = (sql: string): FoundParameter[] => findParameters(sql, deps.dialect(), deps.styles());
  return {
    memory: deps.memory,
    find,
    async ask(sql) {
      const found = find(sql);
      if (found.length === 0) return undefined;
      const fields = paramFields(found, (key) => deps.memory.recall(key));
      if (fields.length > PARAMS_PROMPT_MAX) throw deps.tooMany(fields.length);
      const drafts = await deps.prompt.ask({ fields });
      if (drafts === null) return null;
      deps.memory.remember(drafts);
      return valuesOf(drafts);
    },
  };
}
