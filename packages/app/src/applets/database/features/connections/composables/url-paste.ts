import type { CoreClient } from '@suite/rpc';

import type { useConnectionDraftStore } from '../stores/draft';
import type { SecretBag } from './secrets';

// "Paste a URL" (WP 1.11 scope item 2, CONN-3, Review Focus 4): connections.parseUrl fills the form. A password in
// the URL goes to the secret bag, marked to store; it never stays in the host field or becomes the name.

const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i;

export const looksLikeUrl = (text: string): boolean => URL_LIKE.test(text.trim());

/** Fills the form from `url`; returns the parser's warnings. Throws the core's error when it can't read it. */
export async function importUrl(
  core: CoreClient,
  store: ReturnType<typeof useConnectionDraftStore>,
  bag: SecretBag,
  url: string,
): Promise<string[]> {
  const { draft: parsed, warnings } = await core.connections.parseUrl({ url: url.trim() });
  if (parsed.engine) store.setEngine(parsed.engine);
  const draft = store.draft;
  if (!draft) return warnings;
  for (const key of ['host', 'port', 'database', 'user', 'file', 'socketPath'] as const)
    if (parsed[key] !== undefined) Object.assign(draft, { [key]: parsed[key] });
  if (parsed.ssl) draft.ssl = parsed.ssl;
  if (parsed.options) draft.options = { ...draft.options, ...parsed.options };
  if (draft.name.trim() === '') draft.name = parsed.database ?? parsed.host ?? parsed.file ?? '';
  const password = parsed.secrets?.dbPassword;
  if (password) {
    bag.set('dbPassword', password);
    draft.secretPolicy = { ...draft.secretPolicy, dbPassword: 'store' };
  }
  return warnings;
}
