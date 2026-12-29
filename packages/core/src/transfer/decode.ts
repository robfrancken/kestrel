import { isSuiteError, suiteError } from '@suite/contracts';

import { newlines } from './common';

// Decoding the text files the transfer jobs read (CSV import, Run SQL file): a byte that isn't valid in the file's
// encoding stops the read at its line. It is never replaced with U+FFFD, which would change the user's data without a
// word (hunt 8 F5). The error names the line, never the file's text.

export type FileEncoding = 'utf8' | 'utf16le' | 'latin1';

const ENCODING_NAMES: Record<FileEncoding, string> = {
  utf8: 'UTF-8',
  utf16le: 'UTF-16LE',
  latin1: 'Latin-1',
};

/** Marks the error a read stops with when the file isn't valid in its encoding. */
const INVALID_ENCODING = 'invalidEncoding';

/** Whether `error` is the one a read stops with when the file isn't valid in its encoding. */
export const isInvalidEncoding = (error: unknown): boolean =>
  isSuiteError(error) && error.data?.[INVALID_ENCODING] === true;

/** Decodes a file's chunks, in order, to text; a byte that isn't valid stops it with INVALID_INPUT. */
export class StrictDecoder {
  private readonly encoding: FileEncoding;
  private readonly label: string;
  /** What the error tells the user to do. */
  private readonly fix: string;
  private readonly decoder: TextDecoder;
  /** The bytes of a character the last chunk cut off, which the decoder holds for the next one. */
  private held: Buffer = Buffer.alloc(0);
  /** Line feeds decoded so far. */
  private lines = 0;

  constructor(encoding: FileEncoding, fix: string) {
    this.encoding = encoding;
    this.label = encoding === 'utf8' ? 'utf-8' : encoding;
    this.fix = fix;
    // A byte-order mark is text like any other: callers skip it, so `held` below counts its bytes.
    this.decoder = new TextDecoder(this.label, { fatal: true, ignoreBOM: true });
  }

  /** The text of `chunk`, less a character it cuts off, which comes with the next chunk. */
  decode(chunk: Buffer): string {
    let text: string;
    try {
      text = this.decoder.decode(chunk, { stream: true });
    } catch {
      throw this.invalid(chunk);
    }
    this.lines += newlines(text);
    // Valid text encodes back to the bytes it came from: the rest is a character still to be completed.
    const held = this.held.length + chunk.length - Buffer.byteLength(text, this.encoding);
    this.held =
      held <= chunk.length
        ? Buffer.from(chunk.subarray(chunk.length - held))
        : Buffer.concat([this.held, chunk]).subarray(-held);
    return text;
  }

  /** The end of the text, once the file is read: a character the file cuts off isn't valid. */
  end(): string {
    try {
      return this.decoder.decode();
    } catch {
      throw this.invalid(Buffer.alloc(0));
    }
  }

  /** The error for `chunk`, naming the line of its first byte that isn't valid. */
  private invalid(chunk: Buffer): Error {
    const bytes = Buffer.concat([this.held, chunk]);
    // A lenient decoder replaces the bad bytes, so its text encodes back to the input only up to them.
    const lenient = (input: Buffer, stream: boolean) =>
      new TextDecoder(this.label, { ignoreBOM: true }).decode(input, { stream });
    const again = Buffer.from(lenient(bytes, true), this.encoding);
    let bad = 0;
    while (bad < bytes.length && bytes[bad] === again[bad]) bad++;
    const line = this.lines + newlines(lenient(bytes.subarray(0, bad), false)) + 1;
    const message = `Line ${line} isn't valid ${ENCODING_NAMES[this.encoding]}. ${this.fix}`;
    return suiteError('INVALID_INPUT', message, { data: { [INVALID_ENCODING]: true } });
  }
}
