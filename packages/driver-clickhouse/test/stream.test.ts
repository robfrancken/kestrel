import { ClickHouseError } from '@clickhouse/client-web';
import { describe, expect, it } from 'vitest';

import { readLines, type LineHandlers } from '../src/stream';

// Plan §2.6, step 5: JSONCompactEachRowWithProgress, one JSON object per line, however the bytes are split.

const encoder = new TextEncoder();

const bodyOf = (chunks: Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

const recorder = () => {
  const events: unknown[] = [];
  const handlers: LineHandlers = {
    meta: (columns) => void events.push(['meta', columns]),
    row: (values) => void events.push(['row', values]),
    progress: (progress) => void events.push(['progress', progress]),
    extra: (kind, values) => void events.push([kind, values]),
  };
  return { events, handlers };
};

const ANSWER = [
  '{"progress":{"read_rows":"0","read_bytes":"0","total_rows_to_read":"2","elapsed_ns":"10"}}',
  '{"meta":[{"name":"s","type":"String"},{"name":"n","type":"UInt64"}]}',
  '{"row":["héllo € 🔑","18446744073709551615"]}',
  '{"row":["a\\nb","1"]}',
  '{"progress":{"read_rows":"2","read_bytes":"16","total_rows_to_read":"2","elapsed_ns":"20"}}',
  '{"rows_before_limit_at_least":2}',
  '{"totals":["",  "19"]}',
  '',
].join('\n');

const read = async (chunks: Uint8Array[]) => {
  const { events, handlers } = recorder();
  await readLines(bodyOf(chunks), handlers);
  return events;
};

describe('readLines', () => {
  it('gives the same events however the bytes are split, multibyte characters included', async () => {
    const bytes = encoder.encode(ANSWER);
    const whole = await read([bytes]);
    expect(whole).toEqual([
      ['progress', { read_rows: '0', read_bytes: '0', total_rows_to_read: '2', elapsed_ns: '10' }],
      [
        'meta',
        [
          { name: 's', type: 'String' },
          { name: 'n', type: 'UInt64' },
        ],
      ],
      ['row', ['héllo € 🔑', '18446744073709551615']],
      ['row', ['a\nb', '1']],
      ['progress', { read_rows: '2', read_bytes: '16', total_rows_to_read: '2', elapsed_ns: '20' }],
      ['totals', ['', '19']],
    ]);
    for (let at = 1; at < bytes.length; at++)
      expect(await read([bytes.subarray(0, at), bytes.subarray(at)])).toEqual(whole);
    expect(await read([...bytes].map((byte) => new Uint8Array([byte])))).toEqual(whole);
  });

  it('reads a last line without a newline', async () => {
    expect(await read([encoder.encode('{"row":[1]}')])).toEqual([['row', [1]]]);
  });

  it('turns an exception line into the server’s error', async () => {
    const error = await read([
      encoder.encode(
        '{"meta":[]}\n{"exception":"Code: 241. DB::Exception: Memory limit exceeded. (MEMORY_LIMIT_EXCEEDED) (version 26.8.36.3)"}\n',
      ),
    ]).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ClickHouseError);
    expect(error).toMatchObject({ code: '241', type: 'MEMORY_LIMIT_EXCEEDED' });
  });

  it('reads a line that starts with Code: as the server’s error text', async () => {
    await expect(
      read([
        encoder.encode('Code: 60. DB::Exception: Unknown table expression identifier x. (UNKNOWN_TABLE)\n'),
      ]),
    ).rejects.toMatchObject({ code: '60' });
  });

  it('refuses what it can’t read', async () => {
    for (const line of [
      '{"row":[1]',
      'not json',
      '[1,2]',
      '{"row":[1],"meta":[]}',
      '{"what":1}',
      '{"meta":[{"name":1}]}',
    ])
      await expect(read([encoder.encode(`${line}\n`)])).rejects.toMatchObject({
        code: 'QUERY_ERROR',
        message: 'The server’s answer couldn’t be read.',
      });
  });

  it('awaits a handler’s promise before reading on', async () => {
    let pulls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          if (pulls > 3) return controller.close();
          controller.enqueue(encoder.encode('{"row":[1]}\n'));
        },
      },
      { highWaterMark: 0 },
    );
    const done = readLines(body, {
      meta: () => undefined,
      row: () => gate,
      progress: () => undefined,
      extra: () => undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pulls).toBe(1);
    release();
    await done;
    expect(pulls).toBe(4);
  });
});
