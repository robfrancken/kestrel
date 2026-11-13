import type { MonitorLogLevel } from '@suite/contracts';

import { levelFromWords } from '../levels';
import { numericTime, syslogTime, type EntryTime } from '../time';
import type { SshEvent } from '../types';
import { entry, singleLine } from './common';

// auth.log (monitor design §4.5): syslog lines, with the classic `Nov 14 10:00:00` time (the read's year) or Ubuntu's
// RFC 3339 one. sshd's accepted, failed and invalid-user lines become events with the user, the address and the
// method; a failure is a warning. sudo's `COMMAND=` arguments are redacted later, as every message is.

const CLASSIC =
  /^([A-Z][a-z]{2}) {1,2}(\d{1,2}) (\d{2}:\d{2}:\d{2}) \S{1,255} ([^\s:[]{1,64})(?:\[\d{1,10}\])?: (.*)$/;
const RFC3339 =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})) \S{1,255} ([^\s:[]{1,64})(?:\[\d{1,10}\])?: (.*)$/;

const ACCEPTED = /^Accepted (\S{1,64}) for (\S{1,256}) from (\S{1,64}) port \d{1,5}/;
const FAILED_INVALID = /^Failed (\S{1,64}) for invalid user (\S{0,256}) from (\S{1,64}) port \d{1,5}/;
const FAILED = /^Failed (\S{1,64}) for (\S{1,256}) from (\S{1,64}) port \d{1,5}/;
const INVALID = /^Invalid user (\S{0,256}) from (\S{1,64})/;
const WARNINGS = /authentication failure|incorrect password attempt|FAILED SU/;

function sshEvent(tag: string, message: string): SshEvent | null {
  if (tag !== 'sshd' && tag !== 'sshd-session') return null;
  let found = ACCEPTED.exec(message);
  if (found) return { outcome: 'accepted', user: found[2]!, address: found[3]!, method: found[1]! };
  found = FAILED_INVALID.exec(message);
  if (found) return { outcome: 'invalidUser', user: found[2]!, address: found[3]!, method: found[1]! };
  found = FAILED.exec(message);
  if (found) return { outcome: 'failed', user: found[2]!, address: found[3]!, method: found[1]! };
  found = INVALID.exec(message);
  return found ? { outcome: 'invalidUser', user: found[1]!, address: found[2]!, method: null } : null;
}

export const auth = singleLine((line, ctx) => {
  let time: EntryTime;
  let tag: string;
  let message: string;
  const classic = CLASSIC.exec(line);
  if (classic) {
    time = syslogTime(classic[1]!, classic[2]!, classic[3]!, ctx);
    [tag, message] = [classic[4]!, classic[5]!];
  } else {
    const rfc = RFC3339.exec(line);
    if (!rfc) return null;
    time = numericTime(rfc[1]!, ctx.offsetMinutes, ctx)!;
    [tag, message] = [rfc[2]!, rfc[3]!];
  }
  const ssh = sshEvent(tag, message);
  const level: MonitorLogLevel = ssh
    ? ssh.outcome === 'accepted'
      ? 1
      : 3
    : WARNINGS.test(message)
      ? 3
      : levelFromWords(message);
  return entry(time, level, message, { unit: tag, ...(ssh ? { ssh } : {}) });
});
