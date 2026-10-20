import {
  suiteError,
  SuiteErrorException,
  type DetectedExternalSource,
  type ExternalSource,
} from '@suite/contracts';

import { beekeeper } from './beekeeper';
import { dbeaver } from './dbeaver';
import { macosAsksFirst } from './paths';
import { sequelAce } from './sequel-ace';
import { tableplus } from './tableplus';
import type { ImportEnvironment, Importer, ImportResult } from './types';

// Every importer, in the order the wizard lists them.

export const IMPORTERS: Record<ExternalSource, Importer> = { tableplus, dbeaver, beekeeper, sequelAce };

/**
 * Why a source that is there can't be read, for the user. The importers' and the reader's messages name the file and
 * the problem, never its contents (a parser's own message stays in `detail`).
 */
const unavailableReason = (error: unknown): string =>
  error instanceof SuiteErrorException ? error.message : 'Its file could not be read';

/**
 * What detection finds of each source in `env` (ROB-130). A default location where macOS asks first is never read
 * here: the source is `chooseFile`, with that location as a hint. A file that can't be read, or doesn't answer in time,
 * is `unavailable` with the reason. Sources are read concurrently, each off the core's threadpool (source-file.ts).
 */
export async function detectSources(
  env: ImportEnvironment,
  importers: readonly Importer[] = Object.values(IMPORTERS),
): Promise<DetectedExternalSource[]> {
  return Promise.all(
    importers.map(async (importer): Promise<DetectedExternalSource> => {
      const { source } = importer;
      const notFound = { source, status: 'notFound', found: false, path: null, count: null } as const;
      const file = importer.defaultPath(env);
      if (file === null) return notFound;
      if (macosAsksFirst(env, file))
        return { source, status: 'chooseFile', found: false, path: file, count: null };
      try {
        const { candidates } = await importer.read(file, { includeSecrets: false });
        return { source, status: 'found', found: true, path: file, count: candidates.length };
      } catch (error) {
        if ((error as { code?: unknown }).code === 'NOT_FOUND') return notFound;
        const reason = unavailableReason(error);
        return { source, status: 'unavailable', found: true, path: file, count: null, reason };
      }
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
  if (file === undefined && macosAsksFirst(env, target))
    throw suiteError(
      'NOT_FOUND',
      `macOS protects the folder ${importer.label} keeps its connections in; choose its file instead`,
    );
  const { candidates, secrets } = await importer.read(target, { includeSecrets });
  return { candidates, secrets };
}
