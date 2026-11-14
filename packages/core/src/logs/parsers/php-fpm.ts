import { levelByName } from '../levels';
import { monthNumber, timeOf } from '../time';
import { entry, singleLine } from './common';
import { phpFatal } from './php';

// PHP-FPM's error log (monitor design §4.5): `[14-Nov-2026 10:00:00] WARNING: [pool www] …` in the server's time.
// Reaching pm.max_children, a child that exited on a signal, and a PHP fatal error a child wrote are errors.

const LINE = /^\[(\d{2})-([A-Z][a-z]{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?\] (\w{1,10}): (.*)$/;
const POOL = /^\[pool ([^\]\s]{1,64})\] /;
const ERRORS = /pm\.max_children|exited on signal/;

export const phpFpm = singleLine((line, ctx) => {
  const found = LINE.exec(line);
  if (!found) return null;
  const [, day, month, year, hours, minutes, seconds, fraction, level, message] = found;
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
  const exception = phpFatal(message!);
  const named = levelByName(level!);
  return entry(at, exception || ERRORS.test(message!) ? (Math.max(named, 4) as 4 | 5) : named, message!, {
    unit: POOL.exec(message!)?.[1] ?? null,
    ...(exception ? { exception } : {}),
  });
});
