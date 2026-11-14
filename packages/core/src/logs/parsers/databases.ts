import type { MonitorLogLevel } from '@suite/contracts';

import { levelByName } from '../levels';
import { monthNumber, numericTime, timeOf, zoneMinutes } from '../time';
import { entry, singleLine, type LineParser } from './common';

// The database servers' logs (monitor design §4.5). MySQL 8's `…Z 12 [Warning] [MY-013360] [Server] …` and MariaDB's
// `2026-11-14 10:00:00 0 [Note] …` in the server's time. PostgreSQL with Debian's prefix `%m [%p] %q%u@%d `: its
// DETAIL, HINT, STATEMENT and CONTEXT lines, and a statement's tab-indented lines, continue the entry before. Redis's
// `1:M 14 Nov 2026 10:00:00.123 * …`, where `#` is a warning.

const MYSQL =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})) \d{1,20} \[(System|Warning|Error|Note)\] (.*)$/;
const MARIADB = /^(\d{4}-\d{2}-\d{2} {1,2}\d{1,2}:\d{2}:\d{2}) \d{1,20} \[(\w{1,10})\] (.*)$/;

export const mysql = singleLine((line, ctx) => {
  const found = MYSQL.exec(line) ?? MARIADB.exec(line);
  if (!found) return null;
  const [, time, level, message] = found;
  return entry(numericTime(time!, ctx.offsetMinutes, ctx)!, levelByName(level!), message!);
});

const POSTGRES =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,9})?) ([A-Za-z]{1,6}|[+-]\d{2}(?::?\d{2})?) \[\d{1,10}\] (?:[^\s@]{0,63}@\S{0,63} )?(LOG|ERROR|FATAL|PANIC|WARNING|NOTICE|INFO|DEBUG[1-5]?|DETAIL|HINT|STATEMENT|CONTEXT|QUERY|LOCATION):\s+(.*)$/;
const CONTINUES = new Set(['DETAIL', 'HINT', 'STATEMENT', 'CONTEXT', 'QUERY', 'LOCATION']);

export const postgresql: LineParser = {
  multiline: true,
  line(line, ctx) {
    const found = POSTGRES.exec(line);
    if (!found) return { more: line };
    const [, time, zone, level, message] = found;
    if (CONTINUES.has(level!)) return { more: `${level}:  ${message}` };
    return entry(
      numericTime(time!, zoneMinutes(zone!) ?? ctx.offsetMinutes, ctx)!,
      levelByName(level!),
      message!,
    );
  },
};

const REDIS =
  /^\d{1,10}:[XCSM] (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))? ([.\-*#]) (.*)$/;
const REDIS_LEVELS: Readonly<Record<string, MonitorLogLevel>> = { '.': 0, '-': 0, '*': 2, '#': 3 };

export const redis = singleLine((line, ctx) => {
  const found = REDIS.exec(line);
  if (!found) return null;
  const [, day, month, year, hours, minutes, seconds, fraction, mark, message] = found;
  const at = timeOf(
    {
      year: Number(year),
      month: monthNumber(month!),
      day: Number(day),
      hours: Number(hours),
      minutes: Number(minutes),
      seconds: Number(seconds),
      fraction,
    },
    ctx.offsetMinutes,
    ctx,
  );
  return entry(at, REDIS_LEVELS[mark!] ?? 1, message!);
});
