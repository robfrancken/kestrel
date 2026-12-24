import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Transform } from 'node:stream';

import { suiteError, type CsvImportOptions } from '@suite/contracts';
import { parse, type Parser } from 'csv-parse';

import { StrictDecoder, type FileEncoding } from '../decode';
import { ioError } from '../io';
import { detectDelimiter, detectEncoding } from './detect';

// Streaming CSV reading for preview and import: decoding, then csv-parse. Each field keeps whether it was quoted, so
// the NULL text and empty-as-NULL rules apply only to unquoted fields (a quoted "" stays an empty string). Text that
// isn't valid in the encoding stops the read at its line: it is never replaced with U+FFFD (hunt 8 F5).

/** Bytes read up front to detect the encoding and delimiter. */
export const SAMPLE_BYTES = 64 * 1024;

export interface CsvFormat {
  encoding: FileEncoding;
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

/** Decodes chunks of `encoding` to text, counting the bytes that passed; a byte that isn't valid stops it. */
class Decode extends Transform {
  private readonly decoder: StrictDecoder;
  bytes = 0;

  constructor(encoding: FileEncoding) {
    super({ decodeStrings: true, readableObjectMode: false });
    this.decoder = new StrictDecoder(
      encoding,
      "Choose the file's encoding, Latin-1 for example, and try again.",
    );
  }

  override _transform(
    chunk: Buffer,
    _encoding: string,
    done: (error?: Error | null, data?: string) => void,
  ): void {
    this.bytes += chunk.length;
    let text: string;
    try {
      text = this.decoder.decode(chunk);
    } catch (error) {
      done(error as Error);
      return;
    }
    done(null, text);
  }

  override _flush(done: (error?: Error | null, data?: string) => void): void {
    try {
      done(null, this.decoder.end());
    } catch (error) {
      done(error as Error);
    }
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
