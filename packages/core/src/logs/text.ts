// A server's log text made safe to store and show (monitor design §4.5, redaction step 1): ANSI escapes go whole, and
// every other control character but tab goes (a detail keeps its newlines), with the bidi and invisible formatting
// characters that could make a line read as another. The same set as {applet.deploy}'s log lines.

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]{0,32}[ -/]{0,8}[@-~]|\u009b[0-?]{0,32}[ -/]{0,8}[@-~]|\u001b[@-_]/g;
const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const CONTROL_BUT_NEWLINE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** One line: no control characters but tab. */
export const cleanLine = (text: string): string => text.replace(ANSI, '').replace(CONTROL, '');

/** Several lines: no control characters but tab and newline. */
export const cleanLines = (text: string): string => text.replace(ANSI, '').replace(CONTROL_BUT_NEWLINE, '');
