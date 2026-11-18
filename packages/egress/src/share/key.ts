import { createHash, timingSafeEqual } from 'node:crypto';

// The share key (sites Phase 3 plan §3.4, Q12): a visitor's first request carries it as `?share-key=<key>` and is
// redirected to the same URL without it, with the key in an HttpOnly cookie; later requests need the cookie. The key
// is compared in constant time, and neither the parameter nor the cookie ever reaches the site. Node built-ins only:
// the router's worker runs this file.

/** Must match @suite/contracts' SHARE_KEY_PARAMETER (a test keeps the two in step). */
export const SHARE_KEY_PARAMETER = 'share-key';
const COOKIE_PREFIX = 'share_key';

/**
 * The key's cookie, named after the listener's port: a cookie isn't scoped to a port, so two LAN shares on one address
 * would otherwise overwrite each other's.
 */
export const keyCookieName = (port: number): string => `${COOKIE_PREFIX}_${port}`;

/** Whether `candidate` is the key, in time that doesn't depend on where they differ, or on their lengths. */
export function keyMatches(candidate: string, key: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(candidate), digest(key));
}

export type KeyCheck =
  /** The right key in the URL: redirect to `location`, the same target without it. */
  | { kind: 'url'; location: string }
  /** No key in the URL, and the right key in the cookie. */
  | { kind: 'cookie' }
  /** Anything else: no key, a wrong one, or one given twice. */
  | { kind: 'denied' };

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** In any case and any encoding of its name: `?Share-Key=` and `?share%2Dkey=` are the key too. */
const isKeyParameter = (part: string): boolean =>
  decoded(part.split('=', 1)[0] ?? '').toLowerCase() === SHARE_KEY_PARAMETER;

/** `name`'s value in each `Cookie` header. */
function cookieValues(cookieHeaders: readonly string[], name: string): string[] {
  const values: string[] = [];
  for (const header of cookieHeaders)
    for (const pair of header.split(';')) {
      const equals = pair.indexOf('=');
      if (equals !== -1 && pair.slice(0, equals).trim() === name) values.push(pair.slice(equals + 1).trim());
    }
  return values;
}

/** Checks an origin-form target and its `Cookie` headers against the key. */
export function checkKey(
  target: string,
  cookieHeaders: readonly string[],
  key: string,
  cookieName: string,
): KeyCheck {
  const query = target.indexOf('?');
  // Parameters and the separator before each: `;` separates them as well as `&`, as some servers read them.
  const tokens = query === -1 ? [] : target.slice(query + 1).split(/([&;])/);
  const parts = tokens.filter((_token, index) => index % 2 === 0);
  const given = parts.filter(isKeyParameter);
  if (given.length > 0) {
    const [keyPart = ''] = given;
    if (given.length > 1 || !keyMatches(keyPart.slice(keyPart.indexOf('=') + 1), key))
      return { kind: 'denied' };
    const path = target.slice(0, query === -1 ? target.length : query);
    let rest = '';
    for (let index = 0; index < tokens.length; index += 2) {
      const part = tokens[index] ?? '';
      if (part === '' || isKeyParameter(part)) continue;
      rest += rest === '' ? part : `${tokens[index - 1] ?? '&'}${part}`;
    }
    // One leading slash only: `//host` or `/\host` in Location would send the browser to another host.
    const location = `/${path.replace(/^[/\\]+/, '')}${rest === '' ? '' : `?${rest}`}`;
    return { kind: 'url', location };
  }
  return cookieValues(cookieHeaders, cookieName).some((value) => keyMatches(value, key))
    ? { kind: 'cookie' }
    : { kind: 'denied' };
}

/** The `Set-Cookie` value that holds the key until the share's expiry; `secure` behind a tunnel (https). */
export function keyCookie(name: string, key: string, expiresAt: number, secure: boolean): string {
  const seconds = Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));
  return `${name}=${key}; Max-Age=${seconds}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** `rawHeaders` with every share's key cookie taken out of each `Cookie` header (and the header, once empty). */
export function withoutKeyCookies(rawHeaders: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    const name = rawHeaders[index] ?? '';
    const value = rawHeaders[index + 1] ?? '';
    if (name.toLowerCase() !== 'cookie') {
      kept.push(name, value);
      continue;
    }
    const pairs = value
      .split(';')
      .map((pair) => pair.trim())
      .filter((pair) => {
        const cookie = pair.split('=', 1)[0]?.trim() ?? '';
        return pair !== '' && cookie !== COOKIE_PREFIX && !cookie.startsWith(`${COOKIE_PREFIX}_`);
      });
    if (pairs.length > 0) kept.push(name, pairs.join('; '));
  }
  return kept;
}
