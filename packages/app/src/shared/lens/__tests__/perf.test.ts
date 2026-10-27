import type { CodeRunEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { analyse } from '../analyse';
import { gutterMarks } from '../gutter';
import { summaryParts } from '../summary';

// Query-lens design §3.6 and the plan's Review Focus 1: a capped run (1,000 queries) analyses in under 50 ms.

/** A run at the cap: lazy loads and lookups, a third of them with SQL no other query has, over 20 lines. */
function capped(): CodeRunEvent[] {
  const unique = (i: number): string =>
    `select \`id\`, \`title\`, \`body\` from \`posts\` where \`user_id\` = ${i} and \`status\` = 'draft' ` +
    `order by \`created_at\` desc limit 10 offset ${i * 10} -- page ${i}`;
  const lazy = 'select * from `posts` where `posts`.`user_id` = ? and `posts`.`user_id` is not null';
  const eager = 'select * from `users` where `users`.`id` in (?, ?, ?, ?, ?) limit 1';
  const events: CodeRunEvent[] = Array.from({ length: 1000 }, (_, i): CodeRunEvent => {
    const line = (i % 20) + 1;
    const kind = i % 3;
    return {
      type: 'query',
      sql: kind === 0 ? unique(i) : kind === 1 ? lazy : eager,
      bindings: kind === 0 ? [] : kind === 1 ? [i] : [i, i + 1, i + 2, i + 3, i + 4],
      timeMs: (i % 7) * 0.4,
      connection: 'mysql',
      driver: 'mysql',
      database: 'shop',
      origin: { file: i % 2 ? 'app/Models/User.php' : 'code://users', line: i % 2 ? 42 : line },
      scratchpadLine: line,
      rows: null,
    };
  });
  events.push({ type: 'status', code: 'truncated', detail: 'queries' });
  return events;
}

describe('the lens budget', () => {
  it('analyses 1,000 queries in under 50 ms', () => {
    // Warm up the JIT on runs of their own, then take the best of five, as the other test files share the CPU. Every
    // run is a fresh array, so the memo can't help.
    for (let warmUp = 0; warmUp < 3; warmUp++) analyse(capped(), { slowMs: 100 });
    let best = Infinity;
    for (let attempt = 0; attempt < 5; attempt++) {
      const events = capped();
      const start = performance.now();
      const lens = analyse(events, { slowMs: 100 });
      summaryParts(lens);
      gutterMarks(lens);
      best = Math.min(best, performance.now() - start);
      expect(lens.counts).toMatchObject({ queries: 1000, truncated: true });
    }
    expect(best).toBeLessThan(50);
  });
});
