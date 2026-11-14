import { serviceEnvText, suiteError, type ServiceEnvLine } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { localS3KeysOf, type LocalS3KeyStore } from '../native/s3-keys';

// sites.services.copyEnv (B8, 2.78.0; WP 13.25): `.env` lines put on the clipboard whole, with the value of each hidden
// line filled in here: the S3 secret key, the only value the core holds back. The text goes to main.copySecret, as
// push-to-deploy's private key does, so the secret never reaches a window; main clears the clipboard after 60 s.

/** What main.copySecret takes. */
const MAX_TEXT = 4096;

export interface CopyEnvDeps {
  s3Keys: Pick<LocalS3KeyStore, 'secretKey'>;
  /** main.copySecret: whether the clipboard took the text. */
  copySecret(text: string, signal: AbortSignal): Promise<boolean>;
}

export async function copyEnvLines(
  lines: readonly ServiceEnvLine[],
  deps: CopyEnvDeps,
  signal: AbortSignal,
): Promise<{ copied: boolean }> {
  const filled: ServiceEnvLine[] = [];
  for (const line of lines) {
    if (line.hidden !== true) {
      filled.push({ key: line.key, value: line.value });
      continue;
    }
    if (line.key !== 'AWS_SECRET_ACCESS_KEY')
      throw suiteError('INVALID_INPUT', `There is no value to copy for ${line.key}`);
    const secret = await deps.s3Keys.secretKey();
    if (secret === null) throw suiteError('INVALID_INPUT', 'Set up S3 storage first: it has no key yet');
    filled.push({ key: line.key, value: secret });
  }
  const text = serviceEnvText(filled);
  if (text.length > MAX_TEXT) throw suiteError('INVALID_INPUT', 'Those lines are too long to copy at once');
  return { copied: await deps.copySecret(text, signal).catch(() => false) };
}

/** The core's copy, through this computer's S3 pair and main's clipboard. */
export const copyEnvOf = (core: CoreServices): CopyEnvDeps => ({
  s3Keys: localS3KeysOf(core),
  copySecret: async (text, signal) => (await core.main.main.copySecret({ secret: text }, { signal })).copied,
});
