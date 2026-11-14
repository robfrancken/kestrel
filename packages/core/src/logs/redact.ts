import { MONITOR_LOG_DETAIL_BYTES, MONITOR_LOG_MESSAGE_BYTES, type MonitorLogKind } from '@suite/contracts';

import { cut, redactLogContext, secretKey } from '#core/capture/redact';
import { REDACTED, redactSecretShapes } from '#core/util/redact';
import { mysqlWithoutLiterals, postgresWithoutLiterals } from './sql';
import { cleanLine, cleanLines } from './text';
import type { ParsedEntry } from './types';

// Monitor applet design §4.5, Redaction: in the core, before anything is stored, in this order. (1) Control characters
// go, tab kept. (2) The `.env` mask ran on the server already. (3) Secret shapes, the sites inspector's redactor. (4) A
// URL query's value under a secret-looking key (and `token`, `signature`, `code`, `state`) in access and error lines.
// (5) Laravel's JSON context by key. (6) A database log's SQL without its literals. (7) sudo's `COMMAND=` goes through
// (3) as every message does. A PHP frame's arguments go too: a trace can print a password passed to a constructor.
// Then the message is cut at 4 KiB and the detail at 32 KiB: after redaction, so the redactor saw each secret whole.

/** A query's `name=value` pairs, in a URL or a request line. */
const QUERY_PAIR = /([?&;])([^=&\s"#;?]{1,128})=([^&\s"#;]*)/g;
const SECRET_PARAMS = new Set(['token', 'signature', 'code', 'state']);
const secretParam = (name: string): boolean => secretKey(name) || SECRET_PARAMS.has(name.toLowerCase());

export const withoutSecretParams = (text: string): string =>
  text.replace(QUERY_PAIR, (pair, separator: string, name: string, value: string) =>
    value !== '' && secretParam(name) ? `${separator}${name}=${REDACTED}` : pair,
  );

/** A long option with a secret-looking name and its value: `--password=x`, or `--token x`. */
const SECRET_OPTION = /(?<=^|\s)(--([A-Za-z][\w-]{0,63}))(=|\s+)(\S+)/g;

/**
 * sudo's `COMMAND=…` (step 7): each secret-looking long option's value, which secret shapes miss after a `--`. The
 * rest of the command then goes through secret shapes with the message.
 */
function withoutSecretOptions(message: string): string {
  const at = message.indexOf('COMMAND=');
  if (at < 0) return message;
  return (
    message.slice(0, at) +
    message
      .slice(at)
      .replace(SECRET_OPTION, (option, flag: string, name: string, separator: string) =>
        secretParam(name) ? `${flag}${separator}${REDACTED}` : option,
      )
  );
}

/**
 * `#0 /app/x.php(10): PDO->__construct('…', 'root', '…')` as `#0 /app/x.php(10): PDO->__construct(…)`: a detail's line
 * that is a frame, or (`anywhere`) a frame inside a message, where nginx and PHP-FPM print PHP's stderr line by line
 * (`child 12 said into stderr: "#0 …('app', 'pw')"`). The arguments run to the line's last `)`.
 */
function withoutFrameArgs(line: string, anywhere = false): string {
  const start = anywhere ? line.search(/#\d{1,4} /) : /^#\d{1,4} /.test(line) ? 0 : -1;
  if (start < 0) return line;
  const call = line.indexOf('): ', start);
  const from = call >= 0 ? call : line.indexOf(']: ', start);
  const open = from < 0 ? -1 : line.indexOf('(', from + 3);
  const close = line.lastIndexOf(')');
  return open < 0 || close <= open + 1 ? line : `${line.slice(0, open)}(…)${line.slice(close + 1)}`;
}

export function redact(entry: ParsedEntry, kind: MonitorLogKind): ParsedEntry {
  let message = withoutFrameArgs(cleanLine(entry.message), true);
  let detail = entry.detail === null ? null : cleanLines(entry.detail);
  // A container may be either database: each step changes only the SQL its markers point at.
  if (kind === 'postgresql' || kind === 'docker')
    ({ message, detail } = postgresWithoutLiterals(message, detail));
  if (kind === 'mysql' || kind === 'docker') message = mysqlWithoutLiterals(message);
  if (kind === 'auth') message = withoutSecretOptions(message);

  const urls = entry.access !== undefined || entry.nginx !== undefined;
  const text = (value: string): string => redactSecretShapes(urls ? withoutSecretParams(value) : value);
  const field = (value: string): string => cut(text(cleanLine(value)), MONITOR_LOG_MESSAGE_BYTES);
  const maybe = (value: string | null): string | null => (value === null ? null : field(value));

  if (detail !== null) {
    detail = detail.split('\n').map(withoutFrameArgs).join('\n');
    // Laravel's context by key first, then every value by shape: a key that isn't secret-named (`connection`, `jwt`)
    // can still hold a URL's password or a token.
    detail = cut(text(kind === 'laravel' ? redactLogContext(detail, []) : detail), MONITOR_LOG_DETAIL_BYTES);
  }
  const { access, nginx, exception, ssh } = entry;
  return {
    ...entry,
    message: cut(text(message), MONITOR_LOG_MESSAGE_BYTES),
    detail,
    unit: maybe(entry.unit),
    ...(access && {
      access: {
        ...access,
        address: field(access.address),
        method: field(access.method),
        path: field(access.path),
        referer: maybe(access.referer),
        agent: maybe(access.agent),
      },
    }),
    ...(nginx && {
      nginx: {
        client: maybe(nginx.client),
        server: maybe(nginx.server),
        request: maybe(nginx.request),
        upstream: maybe(nginx.upstream),
      },
    }),
    ...(exception && {
      exception: {
        class: field(exception.class),
        message: field(exception.message),
        file: maybe(exception.file),
        line: exception.line,
        frames: exception.frames.map((frame) => ({
          file: maybe(frame.file),
          line: frame.line,
          call: maybe(frame.call),
        })),
      },
    }),
    ...(ssh && {
      ssh: { ...ssh, user: field(ssh.user), address: field(ssh.address), method: maybe(ssh.method) },
    }),
  };
}
