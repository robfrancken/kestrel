import { levelByName } from '../levels';
import { numericTime } from '../time';
import { entry, singleLine } from './common';

// Process managers and workers (monitor design §4.5). Supervisor's `2026-11-14 10:00:00,123 INFO …` in the server's
// time: an unexpected exit and the FATAL state are errors, with the program as the unit. Laravel's queue:work lines in
// UTC, `2026-11-14 10:00:00 App\Jobs\SendInvoice …… 12.58ms DONE` (and the older `[…][id] Failed: App\Jobs\X`): a
// failure is an error, with the job class as the unit. Any other worker output is a generic line.

const SUPERVISOR = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{1,9}) (\w{1,8}) (.*)$/;
const PROGRAM = /^(?:exited|spawned|success|gave up|stopped|killing|waiting for): '?([\w.:@-]{1,128})/;

export const supervisor = singleLine((line, ctx) => {
  const found = SUPERVISOR.exec(line);
  if (!found) return null;
  const [, time, level, message] = found;
  const failed =
    (message!.startsWith('exited: ') && message!.includes('not expected')) ||
    message!.includes('entered FATAL state');
  const named = levelByName(level!);
  return entry(
    numericTime(time!, ctx.offsetMinutes, ctx)!,
    failed ? (named === 5 ? 5 : 4) : named,
    message!,
    {
      unit: PROGRAM.exec(message!)?.[1] ?? null,
    },
  );
});

/** The dots, an optional run time, then the status. */
const QUEUE =
  /^\s{0,8}(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (\S{1,256}) \.{1,512}(?: [\d.]{1,12} ?[a-zµ]{1,3})? (RUNNING|DONE|FAIL)\s{0,8}$/;
const QUEUE_OLD =
  /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]\[[^\]]{0,64}\] (Processing|Processed|Failed):\s{1,8}(\S{1,256})/;

export const worker = singleLine((line, ctx) => {
  const found = QUEUE.exec(line);
  if (found)
    return entry(numericTime(found[1]!, 0, ctx)!, found[3] === 'FAIL' ? 4 : 1, line.trim(), {
      unit: found[2]!,
    });
  const old = QUEUE_OLD.exec(line);
  return old
    ? entry(numericTime(old[1]!, 0, ctx)!, old[2] === 'Failed' ? 4 : 1, line.trim(), { unit: old[3]! })
    : null;
});
