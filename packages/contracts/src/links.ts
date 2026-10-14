import { APPLET_ID_PATTERN } from './applets';
import { suiteError } from './errors';
import { handoffSpec, type HandoffSpec } from './handoffs';
import { ENVIRONMENT_KEY_PATTERN } from './projects';

// Suite principles and shell design §5.2: deep links. Only commands on the link allowlist open from a link, and a
// link opened from outside the app always shows a confirmation sheet and never executes anything (F4, WP 11.4).
// The scheme is the brand's executableName, which contracts can't import, so every function takes it.

/** The decoded JSON payload, in UTF-8 bytes. */
export const DEEP_LINK_PAYLOAD_MAX_BYTES = 32 * 1024;
/** The whole URL, in characters. */
export const DEEP_LINK_MAX_LENGTH = 64 * 1024;

/** Why a link was refused: `data.reason` of the INVALID_INPUT error. */
export type DeepLinkProblem =
  'scheme' | 'shape' | 'tooLong' | 'notAllowed' | 'payloadTooLarge' | 'payloadEncoding' | 'payloadInvalid';

/** `<scheme>://<applet>/<command>?project=<project-file name>&env=<environment key>&p=<base64url JSON>` */
export interface DeepLink {
  commandId: string;
  spec: HandoffSpec;
  project: string | null; // matched against a Project's project-file name, else its local name
  env: string | null; // an environment key; only with a project
  payload: unknown; // the command's payload schema output
}

const MESSAGES: Record<DeepLinkProblem, string> = {
  scheme: "The link doesn't use this app's scheme",
  shape: 'The link is malformed',
  tooLong: 'The link is too long',
  notAllowed: 'The command is not on the link allowlist',
  payloadTooLarge: 'The link payload is too large',
  payloadEncoding: 'The link payload is not base64url-encoded JSON',
  payloadInvalid: "The link payload doesn't fit the command",
};

/** The INVALID_INPUT error for a refused link. Its message never repeats the link or its payload. */
function refused(reason: DeepLinkProblem) {
  return suiteError('INVALID_INPUT', MESSAGES[reason], { data: { reason } });
}

const COMMAND_PATTERN = /^[a-z][A-Za-z0-9]*$/;
const QUERY_KEYS = new Set(['project', 'env', 'p']);
const BASE64URL = /^[A-Za-z0-9_-]*$/;

function toBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The bytes of unpadded base64url text, or null when it isn't that. */
function fromBase64url(text: string): Uint8Array | null {
  if (!BASE64URL.test(text) || text.length % 4 === 1) return null;
  const base64 = text
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(text.length / 4) * 4, '=');
  try {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The allowlisted spec for a command id, or the refusal. */
function linkSpec(commandId: string): HandoffSpec {
  const spec = handoffSpec(commandId);
  if (spec === null || !spec.link) throw refused('notAllowed');
  return spec;
}

/** project must be non-empty; env must be an environment key and needs a project. */
function checkContext(project: string | null, env: string | null): void {
  if (project === '' || (env !== null && (project === null || !ENVIRONMENT_KEY_PATTERN.test(env))))
    throw refused('shape');
}

/** The one value of a query parameter; repeating one is malformed. */
function single(query: URLSearchParams, key: string): string | null {
  const values = query.getAll(key);
  if (values.length > 1) throw refused('shape');
  return values[0] ?? null;
}

/**
 * Validates everything (scheme, shape, allowlist, size, payload schema). Throws INVALID_INPUT with
 * `data: { reason: DeepLinkProblem }` and a message that never repeats the payload.
 */
export function parseDeepLink(url: string, scheme: string): DeepLink {
  if (url.length > DEEP_LINK_MAX_LENGTH) throw refused('tooLong');
  const separator = url.indexOf('://');
  if (separator < 0 || url.slice(0, separator).toLowerCase() !== scheme.toLowerCase())
    throw refused('scheme');
  const match = /^([^/?#]+)\/([^/?#]+)(?:\?([^#]*))?$/.exec(url.slice(separator + 3));
  const [, applet = '', command = '', search = ''] = match ?? [];
  if (!APPLET_ID_PATTERN.test(applet) || !COMMAND_PATTERN.test(command)) throw refused('shape');
  const spec = linkSpec(`${applet}.${command}`);

  const query = new URLSearchParams(search);
  for (const key of query.keys()) if (!QUERY_KEYS.has(key)) throw refused('shape');
  const project = single(query, 'project');
  const env = single(query, 'env');
  checkContext(project, env);

  const p = single(query, 'p');
  let json: unknown = {};
  if (p !== null) {
    const bytes = fromBase64url(p);
    if (bytes === null) throw refused('payloadEncoding');
    if (bytes.length > DEEP_LINK_PAYLOAD_MAX_BYTES) throw refused('payloadTooLarge');
    try {
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw refused('payloadEncoding');
    }
  }
  const payload = spec.payload.safeParse(json);
  if (!payload.success) throw refused('payloadInvalid');
  return { commandId: spec.commandId, spec, project, env, payload: payload.data };
}

/**
 * The link for an allowlisted command. Throws INVALID_INPUT: 'notAllowed' for a command with link: false,
 * 'payloadInvalid' when the payload fails its schema, 'payloadTooLarge', 'shape' or 'tooLong'. `p` is written only
 * for a payload with keys.
 */
export function formatDeepLink(
  link: { commandId: string; project?: string | null; env?: string | null; payload: unknown },
  scheme: string,
): string {
  const spec = linkSpec(link.commandId);
  const project = link.project ?? null;
  const env = link.env ?? null;
  checkContext(project, env);
  const payload = spec.payload.safeParse(link.payload);
  if (!payload.success) throw refused('payloadInvalid');

  const params: string[] = [];
  if (project !== null) params.push(`project=${encodeURIComponent(project)}`);
  if (env !== null) params.push(`env=${env}`);
  if (Object.keys(payload.data as object).length > 0) {
    const bytes = new TextEncoder().encode(JSON.stringify(payload.data));
    if (bytes.length > DEEP_LINK_PAYLOAD_MAX_BYTES) throw refused('payloadTooLarge');
    params.push(`p=${toBase64url(bytes)}`);
  }
  const url = `${scheme}://${spec.commandId.replace('.', '/')}${params.length > 0 ? `?${params.join('&')}` : ''}`;
  if (url.length > DEEP_LINK_MAX_LENGTH) throw refused('tooLong');
  return url;
}
