import type { CodeRecordedLevel, CodeWrite } from '@suite/contracts';

import type { LoaderOptions } from './script';

// Query-lens design §5.1 and §5.5: what each level asks of the loader. Only an Apply carries its dry run's writes.

export function loaderOptionsFor(
  level: CodeRecordedLevel,
  expectWrites: CodeWrite[] | null,
): Pick<LoaderOptions, 'level' | 'expectWrites'> {
  if (level !== 'apply') return { level, expectWrites: null };
  if (expectWrites === null) throw new Error('An Apply needs its dry run’s writes');
  return { level, expectWrites };
}
