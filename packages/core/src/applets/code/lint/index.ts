import type { CodeLintFinding } from '@suite/contracts';

import { lexPhp } from './lexer';
import { matchRules } from './rules';

// Query-lens design §5.6: the pre-run lint. It is advisory: dynamic calls (`$model->{$method}()`,
// `call_user_func`) and code inside app files get past it.

export { lexPhp, type PhpToken } from './lexer';

/** The findings for a scratchpad's code, sorted by position: one per risky call. */
export function lint(code: string): CodeLintFinding[] {
  return matchRules(lexPhp(code, { significant: true }));
}
