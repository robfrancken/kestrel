// Database 1.x §6.2: the payload's `baseline`, a fast 64-bit hash of a file tab's text when it last matched the disk,
// so a restart can tell unsaved changes from a draft without keeping the text twice. Two 32-bit multiply-xor lanes
// with different seeds and multipliers, mixed with the length at the end. Not for security.

const hex = (value: number): string => (value >>> 0).toString(16).padStart(8, '0');

export function textHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    a = Math.imul(a ^ unit, 0x01000193);
    b = Math.imul(b ^ unit, 0x5bd1e995);
    b ^= b >>> 15;
  }
  a = Math.imul(a ^ text.length ^ (a >>> 16), 0x85ebca6b);
  a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
  b = Math.imul(b ^ text.length ^ (b >>> 16), 0x27d4eb2f);
  b = Math.imul(b ^ (b >>> 13), 0x165667b1);
  return hex(a ^ (a >>> 16)) + hex(b ^ (b >>> 16));
}
