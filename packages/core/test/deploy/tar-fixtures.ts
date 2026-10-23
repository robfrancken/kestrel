// Tests only: tar archives built byte by byte, the way `git archive` writes them (POSIX ustar with pax headers), and
// crafted ones it never would, for the upload source's check (tar-check.ts) and the stage that unpacks them.

/** A ustar header block, its checksum computed. */
export function header(entry: {
  name: string;
  type?: string;
  size?: number;
  mode?: number;
  prefix?: string;
  linkname?: string;
  magic?: string;
}): Buffer {
  const block = Buffer.alloc(512);
  block.write(entry.name, 0, 100, 'utf8');
  block.write(`${(entry.mode ?? 0o664).toString(8).padStart(7, '0')}\0`, 100, 8, 'latin1');
  block.write('0000000\0', 108, 8, 'latin1');
  block.write('0000000\0', 116, 8, 'latin1');
  block.write(`${(entry.size ?? 0).toString(8).padStart(11, '0')}\0`, 124, 12, 'latin1');
  block.write('00000000000\0', 136, 12, 'latin1');
  block.write(entry.type ?? '0', 156, 1, 'latin1');
  block.write(entry.linkname ?? '', 157, 100, 'utf8');
  block.write(entry.magic ?? 'ustar\u000000', 257, 8, 'latin1');
  block.write(entry.prefix ?? '', 345, 155, 'utf8');
  block.fill(0x20, 148, 156);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
  return block;
}

export const padded = (bytes: Buffer): Buffer =>
  Buffer.concat([bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)]);

/** A file member: its header and its padded data. */
export const file = (name: string, text = 'x\n', extra: Partial<Parameters<typeof header>[0]> = {}) => [
  header({ name, size: Buffer.byteLength(text), ...extra }),
  padded(Buffer.from(text)),
];

/** A pax header (`x` for the next member, `g` global) with its records. */
export function pax(type: 'x' | 'g', records: Record<string, string>): Buffer[] {
  const body = Buffer.from(
    Object.entries(records)
      .map(([key, value]) => {
        const rest = ` ${key}=${value}\n`;
        let length = Buffer.byteLength(rest) + 1;
        while (String(length).length + Buffer.byteLength(rest) !== length) length += 1;
        return `${length}${rest}`;
      })
      .join(''),
  );
  return [header({ name: 'pax_header', type, size: body.length, mode: 0o666 }), padded(body)];
}

/** git's global header naming `commit` (none when null), then the members, then the end-of-archive blocks. */
export const tarOf = (members: Buffer[][], commit: string | null): Buffer =>
  Buffer.concat([
    ...(commit === null ? [] : pax('g', { comment: commit })),
    ...members.flat(),
    Buffer.alloc(1024),
  ]);
