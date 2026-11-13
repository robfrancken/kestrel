import { levelByName } from '../levels';
import { monthNumber, timeOf, zoneMinutes } from '../time';
import type { ParseContext, ParsedEntry } from '../types';
import { entry, orNone, singleLine } from './common';
import { phpFatal } from './php';

// nginx (monitor design §4.5). The access log in the combined format, optionally ending in `$request_time`: a 5xx line
// is an error and a 4xx one a warning. The error log in the server's time, its `client:`, `server:`, `request:` and
// `upstream:` parts split out, and a PHP fatal error from FastCGI's stderr read as an exception.

const ACCESS =
  /^(\S{1,255}) \S{1,255} (\S{1,255}) \[(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})\] "(\S{1,32}) (\S{1,8192}) (\S{1,32})" (\d{3}) (\d{1,20}|-) "([^"]*)" "([^"]*)"(?: (\d{1,9}\.\d{1,9}))?/;

export function readAccess(line: string, ctx: ParseContext): ParsedEntry | null {
  const found = ACCESS.exec(line);
  if (!found) return null;
  const [
    ,
    address,
    ,
    day,
    month,
    year,
    hours,
    minutes,
    seconds,
    zone,
    method,
    path,
    ,
    status,
    bytes,
    referer,
    agent,
    time,
  ] = found;
  const code = Number(status);
  const at = timeOf(
    {
      year: Number(year),
      month: monthNumber(month!),
      day: Number(day),
      hours: Number(hours),
      minutes: Number(minutes),
      seconds: Number(seconds),
    },
    zoneMinutes(zone!) ?? ctx.offsetMinutes,
    ctx,
  );
  return entry(at, code >= 500 ? 4 : code >= 400 ? 3 : 1, line, {
    access: {
      address: address!,
      method: method!,
      path: path!,
      status: code,
      bytes: bytes === '-' ? null : Number(bytes),
      referer: orNone(referer!),
      agent: orNone(agent!),
      seconds: time === undefined ? null : Number(time),
    },
  });
}

const ERROR =
  /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}) \[(\w{1,8})\] \d{1,10}#\d{1,10}: (?:\*\d{1,20} )?(.*)$/;
/** One `, name: value` part after the message; a quoted value keeps its escaped quotes. */
const PART = /, (client|server|request|upstream|host|referrer|subrequest): ("(?:[^"\\]|\\.)*"|[^,]*)/g;

const unquote = (value: string): string =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;

/** The parts after the last `, client: ` (a FastCGI message before it may hold anything). */
function errorParts(message: string): Record<string, string> {
  const at = message.lastIndexOf(', client: ');
  const parts: Record<string, string> = {};
  if (at < 0) return parts;
  PART.lastIndex = 0;
  const tail = message.slice(at);
  for (let found = PART.exec(tail); found !== null; found = PART.exec(tail))
    parts[found[1]!] = unquote(found[2]!);
  return parts;
}

export function readError(line: string, ctx: ParseContext): ParsedEntry | null {
  const found = ERROR.exec(line);
  if (!found) return null;
  const [, year, month, day, hours, minutes, seconds, level, message] = found;
  const at = timeOf(
    {
      year: Number(year),
      month: Number(month),
      day: Number(day),
      hours: Number(hours),
      minutes: Number(minutes),
      seconds: Number(seconds),
    },
    ctx.offsetMinutes,
    ctx,
  );
  const parts = errorParts(message!);
  const exception = phpFatal(message!);
  return entry(at, levelByName(level!), message!, {
    nginx: {
      client: parts['client'] ?? null,
      server: parts['server'] ?? null,
      request: parts['request'] ?? null,
      upstream: parts['upstream'] ?? null,
    },
    ...(exception ? { exception } : {}),
  });
}

export const nginxAccess = singleLine(readAccess);
export const nginxError = singleLine(readError);
/** A container's output, where nginx writes both: an access line, else an error line. */
export const nginxEither = singleLine((line, ctx) => readAccess(line, ctx) ?? readError(line, ctx));
