import { hasControl } from './text';

// Git ref names, shared by the applets that hand them to git on some machine (sites' run branch, deploy's refs).

/**
 * Git's `check-ref-format --branch` rules, and never an option or a refspec: no leading `-` or `+`, no `:` (a refspec
 * like `+refs/pull/1/head:refs/heads/main` would overwrite a local branch), no `..`, `@{` or lone `@`, none of
 * `~ ^ ? * [ \`, no `//`, no leading or trailing `/`, no trailing `.`, no component that starts with `.` or ends with
 * `.lock`, no whitespace or control characters. Callers still pass refs to git after `--`.
 */
export function isRefName(name: string): boolean {
  if (name === '' || name === '@' || /^[-+]/.test(name)) return false;
  if (/\s/.test(name) || hasControl(name) || /[:~^?*[\\]/.test(name)) return false;
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false;
  if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false;
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}
