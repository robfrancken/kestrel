// apt's simulation as the applets read it (monitor applet design §4.4, §4.9): what {applet.monitor} lists as pending, and
// what {applet.deploy}'s `updates` area pins. Each `Inst` line names a package, the version it has (none for one that
// comes in new), the version it goes to and the archives that version comes from. The values are the Server's text:
// each caller checks them against its own patterns.

const INST = /^Inst (\S{1,100}) (?:\[([^\]]{1,128})\] )?\((\S{1,128}) (.{1,512}?) \[[^\]]{1,32}\]\)/;

export interface AptInst {
  name: string;
  /** Null for a package that comes in new. */
  from: string | null;
  to: string;
  /** `Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security`. */
  origin: string;
}

/** `Inst <name> [<from>] (<to> <origins> [<arch>])`, or null for any other line. */
export function aptInst(line: string): AptInst | null {
  const found = INST.exec(line);
  if (!found) return null;
  const [, name = '', from, to = '', origin = ''] = found;
  return { name, from: from ?? null, to, origin };
}

/** Whether the version comes from a security pocket: Ubuntu's `<series>-security`, Debian's `Debian-Security`. */
export const isSecurityOrigin = (origin: string): boolean => /-security\b/i.test(origin);
