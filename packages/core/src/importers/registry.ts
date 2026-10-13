import { stat } from 'node:fs/promises';

import { suiteError, type ExternalSource } from '@suite/contracts';

import { beekeeper } from './beekeeper';
import { dbeaver } from './dbeaver';
import { sequelAce } from './sequel-ace';
import { tableplus } from './tableplus';
import type { ImportEnvironment, Importer, ImportResult } from './types';

// Every importer, in the order the wizard lists them.

export const IMPORTERS: Record<ExternalSource, Importer> = { tableplus, dbeaver, beekeeper, sequelAce };

export interface DetectedSource {
  source: ExternalSource;
  found: boolean;
  path: string | null;
  count: number | null;
}

const isFile = async (file: string): Promise<boolean> => {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
};

/** Each source's default file in `env`, with how many connections it holds (null when it can't be read). */
export async function detectSources(env: ImportEnvironment): Promise<DetectedSource[]> {
  return Promise.all(
    Object.values(IMPORTERS).map(async (importer): Promise<DetectedSource> => {
      const file = importer.defaultPath(env);
      if (file === null || !(await isFile(file)))
        return { source: importer.source, found: false, path: null, count: null };
      let count: number | null = null;
      try {
        count = (await importer.read(file, { includeSecrets: false })).candidates.length;
      } catch {
        // Found but unreadable: the wizard shows it without a count, and reading it reports the error.
      }
      return { source: importer.source, found: true, path: file, count };
    }),
  );
}

/** Reads `source` from `file`, or from its default location in `env`. */
export async function readSource(
  env: ImportEnvironment,
  source: ExternalSource,
  file: string | undefined,
  includeSecrets: boolean,
): Promise<ImportResult> {
  const importer = IMPORTERS[source];
  const target = file ?? importer.defaultPath(env);
  if (target === null)
    throw suiteError('NOT_FOUND', `${importer.label} doesn't run on this system; choose its file instead`);
  const { candidates, secrets } = await importer.read(target, { includeSecrets });
  return { candidates, secrets };
}
