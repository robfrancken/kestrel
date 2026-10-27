import { CAPTURE_REDACTED, CAPTURED_REQUEST_ID_PATTERN, type CapturedRequest } from '@suite/contracts';

import { analyse, summaryParts, type Lens } from '#app/shared/lens';

// The request inspector (capture and snapshot design §8.4): what its views work out from a captured request. Copy as
// cURL leaves out every redacted header and field, so a pasted command never carries `[redacted]` as a value; the
// queries read through the shared query lens, as a code run's do.

/** A word the shell reads as one argument, whatever it holds. */
const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** The request as a curl command against `origin` (the site's URL), without any redacted header or field. */
export function curlOf(request: CapturedRequest, origin: string): string {
  const pairs = request.query.filter(({ value }) => value !== CAPTURE_REDACTED);
  const query = pairs.length === 0 ? '' : `?${new URLSearchParams(pairs.map(({ key, value }) => [key, value])).toString()}`;
  const parts = ['curl', '-X', request.method, quote(`${origin}${request.path}${query}`)];
  for (const [name, value] of request.request.headers)
    if (value !== CAPTURE_REDACTED) parts.push('-H', quote(`${name}: ${value}`));
  const body = request.request.body?.text ?? null;
  if (body !== null && body !== '') parts.push('--data-raw', quote(body));
  return parts.join(' ');
}

/** A query origin or exception frame's file, for the editor: relative ones are the site's root's. */
export function editorPath(root: string, file: string): string {
  return /^(?:\/|[A-Za-z]:[\\/])/.test(file) ? file : `${root.replace(/[\\/]+$/, '')}/${file}`;
}

/** The request's queries through the query lens. */
export function lensOf(request: CapturedRequest, slowMs: number): Lens {
  return analyse(
    request.queries.map((query) => ({ type: 'query' as const, ...query })),
    { slowMs },
  );
}

/** The lens's summary line as the inspector's own locale keys and values. */
export function lensSummary(lens: Lens): Array<{ key: string; params: Record<string, string | number> }> {
  return summaryParts(lens).map(({ key, params }) => ({ key: key.replace('code.lens.', 'sites.requests.lens.'), params }));
}

export const isRequestId = (id: string): boolean => CAPTURED_REQUEST_ID_PATTERN.test(id);
