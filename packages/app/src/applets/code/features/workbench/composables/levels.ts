import { CODE_RUN_LEVELS, type CodeRunLevel } from '@suite/contracts';

// Query-lens design §5.1 and amendment 1: which safety levels a run offers and which one it starts at. The renderer
// only picks defaults; the core enforces what each level allows and asks the safety ladder for approval.

/** Read-only and Dry run need Laravel's database layer, so plain PHP offers only Write. */
export function availableLevels(laravel: boolean): CodeRunLevel[] {
  return laravel ? [...CODE_RUN_LEVELS] : ['write'];
}

/**
 * Read-only where the environment's effective policy says so (production by default), else Write; runs outside a
 * Project start at Write, and so does plain PHP, which has no other level.
 */
export function defaultLevel(input: {
  readOnlyByDefault: boolean;
  inProject: boolean;
  laravel: boolean;
}): CodeRunLevel {
  return input.laravel && input.inProject && input.readOnlyByDefault ? 'readOnly' : 'write';
}

/**
 * The level a run uses: the one chosen for this target, else the default. A choice is never turned into Write when the
 * target turns out not to offer it (plain PHP, found by a detect that answered late): the run asks for it anyway, and
 * the core refuses it before the code runs, failing closed.
 */
export function effectiveLevel(
  chosen: CodeRunLevel | undefined,
  input: { readOnlyByDefault: boolean; inProject: boolean; laravel: boolean },
): CodeRunLevel {
  return chosen ?? defaultLevel(input);
}
