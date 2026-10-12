import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { collect, formatMarkdown, MATRIX_FILE, renderMarkdown, type Matrix } from './generate.ts';

// `pnpm e2e:trace:check` (WP 3.2): fails when a requirement ID has no spec, manual check or benchmark, when a tag
// names no requirement, or when the committed e2e/TRACEABILITY.md differs from what `pnpm e2e:trace` would write.

/**
 * The problems found, empty when the matrix is complete and current. `committed` is null when there is no file;
 * `expected` is what `pnpm e2e:trace` writes (formatted by Prettier).
 */
export function checkTraceability(
  matrix: Matrix,
  committed: string | null,
  expected = renderMarkdown(matrix),
): string[] {
  const errors: string[] = [];
  for (const id of matrix.uncovered)
    errors.push(`${id} has no spec, manual check or benchmark: tag a spec in e2e/specs/ with @${id}.`);
  for (const id of matrix.unknownIds)
    errors.push(
      `${id} is not a requirement (e2e/traceability/requirements.json): fix the tag or manual check.`,
    );
  if (committed === null) errors.push('e2e/TRACEABILITY.md is missing: run pnpm e2e:trace.');
  else if (committed !== expected)
    errors.push('e2e/TRACEABILITY.md is out of date: run pnpm e2e:trace and commit it.');
  return errors;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const matrix = collect();
  const committed = existsSync(MATRIX_FILE) ? readFileSync(MATRIX_FILE, 'utf8') : null;
  const errors = checkTraceability(matrix, committed, await formatMarkdown(renderMarkdown(matrix)));
  if (errors.length > 0) {
    console.error(`Traceability check failed (${path.relative(process.cwd(), MATRIX_FILE)}):`);
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }
  console.log(`Traceability complete: ${matrix.rows.length} requirements covered.`);
}
