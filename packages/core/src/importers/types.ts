import type { ExternalSource, ImportCandidate, SecretKey } from '@suite/contracts';

// WP 2.8: importers read other apps' saved connections (spec wp/2.8). One module per source, each behind `Importer`.
// They only read; nothing is written to the source and nothing leaves the machine.

/** Where to look: injectable so tests use fixture homes instead of the real user's files. */
export interface ImportEnvironment {
  home: string;
  platform: NodeJS.Platform;
}

/** Plaintext secrets read from a source, by candidate key. Kept in the core; never sent to the renderer. */
export type ImportedSecrets = Map<string, Partial<Record<SecretKey, string>>>;

export interface ImportResult {
  candidates: ImportCandidate[];
  /** Empty unless the read included secrets and the source stores them readably. */
  secrets: ImportedSecrets;
}

export interface Importer {
  readonly source: ExternalSource;
  /** The app's name, also the name of the group its connections are imported into. */
  readonly label: string;
  /** Whether `read` can import passwords: the source stores them in a form that can be read (DBeaver only). */
  readonly readsSecrets: boolean;
  /** The file this source keeps its connections in on `env.platform`, or null when the app doesn't run there. */
  defaultPath(env: ImportEnvironment): string | null;
  /**
   * Reads the connections in `file`. Rejects NOT_FOUND for a missing file and INVALID_INPUT for one it can't parse;
   * a single entry it can't fully map becomes warnings on its candidate. Decrypts nothing unless `includeSecrets`.
   */
  read(file: string, options: { includeSecrets: boolean }): Promise<ImportResult>;
}
