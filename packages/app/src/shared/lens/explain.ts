import { tokenize } from '@suite/sql-tools';

import { dialectForDriver } from './shape';

// Query-lens design §4.1: whether a captured query has a plan to show, for `code`'s Explain and `sites`' request
// inspector alike.

/** Statements whose plan the database applet's explain shows (`@suite/sql-tools` classifies the same leading words). */
const EXPLAINABLE = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH']);

/**
 * Explain for a query: hidden (null) for a statement without a plan; else on, or off with the reason a plan can't be
 * had: a value the loader altered, or named placeholders the event has no names for.
 */
export function explainState(event: {
  sql: string;
  driver?: string | undefined;
  altered?: boolean | undefined;
}): 'on' | 'altered' | 'namedPlaceholders' | null {
  const tokens = tokenize(event.sql, dialectForDriver(event.driver)).filter(
    (token) => token.type !== 'whitespace' && token.type !== 'comment',
  );
  const first = tokens.find((token) => token.type !== 'punctuation');
  if (!first || !EXPLAINABLE.has(first.text.toUpperCase())) return null;
  if (event.altered === true) return 'altered';
  const named = tokens.some(
    (token, i) =>
      (token.type === 'parameter' && token.text !== '?') ||
      (token.text === ':' && tokens[i + 1]?.type === 'identifier' && tokens[i + 1]?.start === token.end),
  );
  return named ? 'namedPlaceholders' : 'on';
}
