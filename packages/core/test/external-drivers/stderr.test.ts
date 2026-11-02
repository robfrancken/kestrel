import { describe, expect, it } from 'vitest';

import { createStderrLog, STDERR_LINE_MAX_BYTES } from '#core/external-drivers/stderr';
import { recordingLogger } from './fixtures';

// WP 5.1 §3.2.4: a driver's stderr is a log, never protocol. Lines are cut at 8 KiB, at most 200 are kept per 10 s and
// then one line says how many were dropped, and each is redacted before it is logged.

function setup() {
  let now = 0;
  const logger = recordingLogger();
  const log = createStderrLog({
    driverId: 'csv-files',
    logger,
    redact: (text) => text.replaceAll('canary-pw', '[redacted]'),
    now: () => now,
  });
  const lines = () =>
    logger.lines.map((line) => (line.fields as { line?: string } | undefined)?.line ?? line.message);
  return { log, logger, lines, advance: (ms: number) => (now += ms) };
}

describe('a driver’s stderr', () => {
  it('logs each line at info with the driver id, joining chunks and redacting', () => {
    const { log, logger, lines } = setup();
    log.push(Buffer.from('first li'));
    log.push('ne\nsecond canary-pw\r\nthi');
    log.end();
    expect(lines()).toEqual(['first line', 'second [redacted]', 'thi']);
    expect(logger.lines.every((line) => line.level === 'info')).toBe(true);
    expect(logger.lines[0]?.fields).toMatchObject({ driver: 'csv-files' });
  });

  it('cuts a 20 KiB line to 8 KiB', () => {
    const { log, lines } = setup();
    log.push(`${'x'.repeat(20 * 1024)}\nnext\n`);
    expect(lines().map((line) => line.length)).toEqual([STDERR_LINE_MAX_BYTES, 4]);
  });

  it('keeps 200 lines per 10 s, then says how many it dropped', () => {
    const { log, lines, advance } = setup();
    log.push(Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n') + '\n');
    expect(lines()).toHaveLength(200);
    advance(10_000);
    log.push('after\n');
    expect(lines().slice(200)).toEqual(['300 stderr lines dropped', 'after']);
  });

  it('says how many it dropped when the stream ends', () => {
    const { log, lines } = setup();
    log.push(Array.from({ length: 205 }, () => 'flood').join('\n') + '\n');
    log.end();
    expect(lines().at(-1)).toBe('5 stderr lines dropped');
  });
});
