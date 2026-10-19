import type { CodeRecordedLevel, CodeWrite } from '@suite/contracts';

import type { LoaderOptions } from './script';

// Query-lens design §5.1 and §5.5: what each level asks of the loader. Only an Apply carries its dry run's writes.

export type LevelOptions = Pick<LoaderOptions, 'level' | 'expectWrites' | 'rollbackOptional'>;

/**
 * `oldRollbackFlag` is §5.1's one exception to a Dry run failing closed without the app's database layer: a run that
 * passed the old rollback flag outside a Project, where no level asks for approval, still goes ahead on plain PHP with
 * nothing to roll back. Never in a Project environment, so a Dry run there can't commit under a weaker approval.
 */
export function loaderOptionsFor(
  level: CodeRecordedLevel,
  expectWrites: CodeWrite[] | null,
  oldRollbackFlag = false,
): LevelOptions {
  if (level !== 'apply')
    return { level, expectWrites: null, rollbackOptional: level === 'dryRun' && oldRollbackFlag };
  if (expectWrites === null) throw new Error('An Apply needs its dry run’s writes');
  return { level, expectWrites, rollbackOptional: false };
}
