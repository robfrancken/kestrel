// Git's own rules for ref names, shared by every applet that sends one to a code host or a git child process (local
// sites design §9.2, review design §3.6).

/** A control character (C0 or DEL): never part of a ref name. */
const hasControl = (text: string): boolean =>
  [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/**
 * Git's `check-ref-format --branch` rules, and never an option or a refspec: no leading `-` or `+`, no `:` (a refspec
 * like `+refs/pull/1/head:refs/heads/main` would overwrite a local branch), no `..`, `@{` or lone `@`, none of
 * `~ ^ ? * [ \`, no `//`, no leading or trailing `/`, no trailing `.`, no component that starts with `.` or ends with
 * `.lock`, no whitespace or control characters. The core still runs `git check-ref-format` and passes refs after `--`.
 */
export function isRefName(name: string): boolean {
  if (name === '' || name === '@' || /^[-+]/.test(name)) return false;
  if (/\s/.test(name) || hasControl(name) || /[:~^?*[\\]/.test(name)) return false;
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false;
  if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false;
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}
