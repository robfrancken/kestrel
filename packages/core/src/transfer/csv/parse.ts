import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Transform } from 'node:stream';

import { isSuiteError, suiteError, type CsvImportOptions } from '@suite/contracts';
import { parse, type Parser } from 'csv-parse';

import { newlines } from '../common';
import { ioError } from '../io';
import { detectDelimiter, detectEncoding, type CsvEncoding } from './detect';

// Streaming CSV reading for preview and import: decoding, then csv-parse. Each field keeps whether it was quoted, so
// the NULL text and empty-as-NULL rules apply only to unquoted fields (a quoted "" stays an empty string). Text that
// isn't valid in the encoding stops the read at its line: it is never replaced with U+FFFD (hunt 8 F5).

/** Bytes read up front to detect the encoding and delimiter. */
export const SAMPLE_BYTES = 64 * 1024;

export interface CsvFormat {
  encoding: CsvEncoding;
  /** Byte-order mark length to skip. */
  bom: number;
  delimiter: string;
  quote: string;
}

export interface CsvRecord {
  /** Raw field texts as they appear in the file (unquoted). */
  raw: string[];
  /** Field values with the NULL rules applied. */
  values: (string | null)[];
  /** The file line the record ends on (1-based). */
  line: number;
}

/** The first bytes of `filePath`, and its size. IO_ERROR when it can't be read. */
export async function readSample(filePath: string): Promise<{ sample: Buffer; size: number }> {
  const handle = await open(filePath, 'r').catch((error: unknown) => {
    throw ioError(error, `Opening ${filePath}`);
  });
  try {
    const { size } = await handle.stat();
    const sample = Buffer.alloc(Math.min(size, SAMPLE_BYTES));
    await handle.read(sample, 0, sample.length, 0);
    return { sample, size };
  } catch (error) {
    throw ioError(error, `Reading ${filePath}`);
  } finally {
    await handle.close();
  }
}

/** Decodes a sample, dropping a line cut off at its end when the file goes on. */
export function sampleText(
  sample: Buffer,
  format: Pick<CsvFormat, 'encoding' | 'bom'>,
  whole: boolean,
): string {
  const text = new TextDecoder(format.encoding === 'utf8' ? 'utf-8' : format.encoding).decode(
    sample.subarray(format.bom),
  );
  if (whole) return text;
  const cut = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
  return cut > 0 ? text.slice(0, cut) : text;
}

/** The encoding and delimiter: as given, or detected from the sample. */
export function resolveFormat(
  sample: Buffer,
  size: number,
  options: Partial<Pick<CsvImportOptions, 'encoding' | 'delimiter' | 'quote'>>,
): CsvFormat {
  const detected = detectEncoding(sample);
  const encoding = !options.encoding || options.encoding === 'auto' ? detected.encoding : options.encoding;
  // A BOM is skipped whenever it matches the encoding in use.
  const bom = detected.encoding === encoding ? detected.bom : 0;
  const quote = options.quote || '"';
  const delimiter =
    !options.delimiter || options.delimiter === 'auto'
      ? detectDelimiter(sampleText(sample, { encoding, bom }, sample.length >= size), quote)
      : options.delimiter;
  return { encoding, bom, delimiter, quote };
}

const ENCODING_NAMES: Record<CsvEncoding, string> = { utf8: 'UTF-8', utf16le: 'UTF-16LE', latin1: 'Latin-1' };

/** Marks the error a read stops with when the file isn't valid in its encoding. */
const INVALID_ENCODING = 'invalidEncoding';

/** Whether `error` is the one a read stops with when the file isn't valid in its encoding. */
export const isInvalidEncoding = (error: unknown): boolean =>
  isSuiteError(error) && error.data?.[INVALID_ENCODING] === true;

/** Decodes chunks of `encoding` to text, counting the bytes that passed; a byte that isn't valid stops it. */
class Decode extends Transform {
  private readonly encoding: CsvEncoding;
  private readonly label: string;
  private readonly decoder: TextDecoder;
  /** The bytes of a character the last chunk cut off, which the decoder holds for the next one. */
  private held: Buffer = Buffer.alloc(0);
  /** Line feeds decoded so far. */
  private lines = 0;
  bytes = 0;

  constructor(encoding: CsvEncoding) {
    super({ decodeStrings: true, readableObjectMode: false });
    this.encoding = encoding;
    this.label = encoding === 'utf8' ? 'utf-8' : encoding;
    // The file is read past its byte-order mark, so one the decoder sees is data.
    this.decoder = new TextDecoder(this.label, { fatal: true, ignoreBOM: true });
  }

  override _transform(
    chunk: Buffer,
    _encoding: string,
    done: (error?: Error | null, data?: string) => void,
  ): void {
    this.bytes += chunk.length;
    let text: string;
    try {
      text = this.decoder.decode(chunk, { stream: true });
    } catch {
      done(this.invalid(chunk));
      return;
    }
    this.lines += newlines(text);
    // Valid text encodes back to the bytes it came from: the rest is a character still to be completed.
    const held = this.held.length + chunk.length - Buffer.byteLength(text, this.encoding);
    this.held =
      held <= chunk.length
        ? Buffer.from(chunk.subarray(chunk.length - held))
        : Buffer.concat([this.held, chunk]).subarray(-held);
    done(null, text);
  }

  override _flush(done: (error?: Error | null, data?: string) => void): void {
    try {
      done(null, this.decoder.decode());
    } catch {
      done(this.invalid(Buffer.alloc(0)));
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
    return suiteError(
      'INVALID_INPUT',
      `Line ${line} isn't valid ${ENCODING_NAMES[this.encoding]}. Choose the file's encoding, Latin-1 for example, and try again.`,
      { data: { [INVALID_ENCODING]: true } },
    );
  }
}

export interface CsvReader {
  records: AsyncIterable<CsvRecord>;
  /** Bytes of the file read so far (BOM included). */
  bytesRead(): number;
  close(): void;
}

/** Streams the records of `filePath`. Records of any length are returned; callers check the column count. */
export function readCsv(
  filePath: string,
  format: CsvFormat,
  rules: Pick<CsvImportOptions, 'nullText' | 'emptyAsNull' | 'trim'>,
): CsvReader {
  const file = createReadStream(filePath, { start: format.bom });
  const decode = new Decode(format.encoding);
  const parser: Parser = parse({
    delimiter: format.delimiter,
    quote: format.quote,
    relax_column_count: true,
    skip_empty_lines: true,
    trim: rules.trim,
    info: true,
    cast: (value, context) => [value, context.quoting] as const,
  });
  file.on('error', (error) => parser.destroy(ioError(error, `Reading ${filePath}`)));
  decode.on('error', (error) => parser.destroy(error));
  // The file is read from now on: an error before `records` is iterated waits for it there, not crashing the process.
  parser.on('error', () => undefined);
  file.pipe(decode).pipe(parser);
  const toValue = ([text, quoted]: readonly [string, boolean]): string | null => {
    if (!quoted && rules.nullText !== null && text === rules.nullText) return null;
    if (rules.emptyAsNull && text === '') return null;
    return text;
  };
  async function* records(): AsyncGenerator<CsvRecord> {
    try {
      for await (const item of parser as AsyncIterable<{
        record: (readonly [string, boolean])[];
        info: { lines: number };
      }>) {
        yield {
          raw: item.record.map(([text]) => text),
          values: item.record.map(toValue),
          line: item.info.lines,
        };
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && String(error.code).startsWith('CSV_'))
        throw suiteError('INVALID_INPUT', `The CSV file is malformed: ${error.message}`);
      throw error;
    } finally {
      file.destroy();
    }
  }
  return {
    records: records(),
    bytesRead: () => format.bom + decode.bytes,
    close: () => {
      file.destroy();
      parser.destroy();
    },
  };
}
