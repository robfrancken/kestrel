import dgram from 'node:dgram';

// The `.test` DNS responder (sites design §7.3, sites Phase 3 plan §3.2.2): macOS's /etc/resolver/test and a
// systemd-resolved drop-in point `.test` names here. It listens on 127.0.0.1 only and is authoritative for one suffix:
// an A question under it gets 127.0.0.1, any other type gets no records, and every other name is REFUSED. It never
// forwards, recurses or caches, and it answers only a plain standard query with one question; anything else (a
// response, another opcode, compression in the question, an over-long label, another class) gets no answer at all.
// Inbound and loopback only, so it is never in the egress ledger. It logs nothing.

export interface DnsListener {
  readonly port: number;
  /** The bound address while listening: always 127.0.0.1. */
  address(): { address: string; port: number } | null;
  close(): Promise<void>;
}

const HEADER_BYTES = 12;
const MAX_LABEL = 63;
const MAX_NAME = 255;
const TYPE_A = 1;
const CLASS_IN = 1;
const TTL_SECONDS = 60;
const RCODE_REFUSED = 5;

interface Question {
  /** The question as it arrived (name, type and class), echoed back byte for byte. */
  bytes: Buffer;
  /** Lowercased, dot-joined, no trailing dot. */
  name: string;
  type: number;
}

/** The one question of a plain standard query, or null when the packet is anything else. */
function questionOf(packet: Buffer): Question | null {
  if (packet.length < HEADER_BYTES + 5) return null;
  const flags = packet.readUInt8(2);
  const response = (flags & 0x80) !== 0;
  const opcode = (flags >> 3) & 0x0f;
  if (response || opcode !== 0) return null;
  if (packet.readUInt16BE(4) !== 1 || packet.readUInt16BE(6) !== 0 || packet.readUInt16BE(8) !== 0)
    return null;
  if (packet.readUInt16BE(10) > 1) return null; // at most an EDNS OPT record, which is ignored
  const labels: string[] = [];
  let offset = HEADER_BYTES;
  for (;;) {
    if (offset >= packet.length) return null;
    const length = packet.readUInt8(offset);
    offset += 1;
    if (length === 0) break;
    // A pointer (0xc0) or an extended label type: a question names itself in full.
    if ((length & 0xc0) !== 0 || length > MAX_LABEL) return null;
    if (offset + length > packet.length || offset - HEADER_BYTES + length > MAX_NAME) return null;
    labels.push(packet.toString('latin1', offset, offset + length).toLowerCase());
    offset += length;
  }
  if (offset + 4 > packet.length) return null;
  const type = packet.readUInt16BE(offset);
  if (packet.readUInt16BE(offset + 2) !== CLASS_IN) return null;
  return { bytes: packet.subarray(HEADER_BYTES, offset + 4), name: labels.join('.'), type };
}

/** The answer: authoritative, with RD copied and RA off; an A record for 127.0.0.1 when `loopback`. */
function answer(query: Buffer, question: Question, rcode: number, loopback: boolean): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt16BE(query.readUInt16BE(0), 0);
  header.writeUInt8(0x80 | 0x04 | (query.readUInt8(2) & 0x01), 2); // QR, AA, RD as asked
  header.writeUInt8(rcode, 3);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(loopback ? 1 : 0, 6);
  if (!loopback) return Buffer.concat([header, question.bytes]);
  const record = Buffer.alloc(16);
  record.writeUInt16BE(0xc00c, 0); // the name: a pointer to the question's
  record.writeUInt16BE(TYPE_A, 2);
  record.writeUInt16BE(CLASS_IN, 4);
  record.writeUInt32BE(TTL_SECONDS, 6);
  record.writeUInt16BE(4, 10);
  record.set([127, 0, 0, 1], 12);
  return Buffer.concat([header, question.bytes, record]);
}

/**
 * Answers `.<suffix>` names (and the bare suffix) with 127.0.0.1 on UDP 127.0.0.1:`port` (0 picks a free one). Rejects
 * with Node's error (EADDRINUSE) when the port is taken.
 */
export async function listenLoopbackDns(port: number, options: { suffix: string }): Promise<DnsListener> {
  const suffix = options.suffix.toLowerCase();
  const socket = dgram.createSocket({ type: 'udp4' });
  socket.on('message', (packet, sender) => {
    const question = questionOf(packet);
    if (question === null) return;
    const ours = question.name === suffix || question.name.endsWith(`.${suffix}`);
    const reply = ours
      ? answer(packet, question, 0, question.type === TYPE_A)
      : answer(packet, question, RCODE_REFUSED, false);
    socket.send(reply, sender.port, sender.address);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind({ port, address: '127.0.0.1', exclusive: true }, () => {
      socket.off('error', reject);
      // A send that fails later (the asker went away) is never a reason to stop answering.
      socket.on('error', () => undefined);
      resolve();
    });
  });
  const bound = socket.address().port;
  let open = true;
  return {
    port: bound,
    address: () => (open ? { address: socket.address().address, port: bound } : null),
    close: () =>
      new Promise<void>((resolve) => {
        if (!open) return resolve();
        open = false;
        socket.close(() => resolve());
      }),
  };
}
