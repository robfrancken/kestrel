// Database 1.x §7.4 row 9: masking a pre-connect command's secrets in the error output it wrote. Unlike `scrub`
// (transfer/tools/secrets.ts), which replaces one secret after another, this masks the union of every match, so
// secrets that overlap, touch or repeat into each other leave nothing behind.

/**
 * `text` with every occurrence of every non-empty secret (overlapping occurrences included) masked, and its first
 * `maskFirst` characters (where cutting the text can have left part of a secret): each run of masked characters
 * becomes one `***`. Matches are found in the whole text, so one that starts among the first characters is still
 * masked whole.
 */
export function maskSecrets(text: string, secrets: readonly string[], maskFirst = 0): string {
  // +1 where a match starts, −1 where it ends: a character is masked while the running sum is above 0.
  const depth = new Int32Array(text.length + 1);
  let found = false;
  if (maskFirst > 0 && text.length > 0) {
    depth[0] = 1;
    depth[Math.min(maskFirst, text.length)] = -1;
    found = true;
  }
  for (const secret of secrets) {
    if (!secret) continue;
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
      depth[at] = depth[at]! + 1;
      depth[at + secret.length] = depth[at + secret.length]! - 1;
      found = true;
    }
  }
  if (!found) return text;
  const parts: string[] = [];
  let open = 0;
  let masked = false;
  let plainFrom = 0;
  for (let i = 0; i < text.length; i++) {
    open += depth[i]!;
    if (open > 0 && !masked) {
      parts.push(text.slice(plainFrom, i), '***');
      masked = true;
    } else if (open === 0 && masked) {
      plainFrom = i;
      masked = false;
    }
  }
  if (!masked) parts.push(text.slice(plainFrom));
  return parts.join('');
}
