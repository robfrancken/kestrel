import { describe, expect, it } from 'vitest';

import { appendLog, EMPTY_RUN_LOG, logText, stripAnsi } from '../composables/log';

// WP 15.5 (deploy applet design §3.4 "Output volume", §4.1 "Log"): the run tab keeps the last 10,000 lines, with ANSI
// codes stripped; a line split across two output events is one line.

describe('the run log', () => {
  it('strips colour and cursor codes', () => {
    expect(stripAnsi('\u001b[32mok\u001b[0m \u001b[2K\u001b[1Gdone')).toBe('ok done');
  });

  it('joins a line split across chunks, and keeps an unfinished last line apart', () => {
    let log = appendLog(EMPTY_RUN_LOG, 'Install');
    log = appendLog(log, 'ing deps\nDone\npart');
    expect(log.lines).toEqual(['Installing deps', 'Done']);
    expect(log.partial).toBe('part');
    expect(logText(log)).toBe('Installing deps\nDone\npart');
  });

  it('treats CRLF and a bare CR as one line end', () => {
    expect(appendLog(EMPTY_RUN_LOG, 'a\r\nb\rc\n').lines).toEqual(['a', 'b', 'c']);
  });

  it('keeps only the newest lines past the cap, counting what it dropped', () => {
    const log = appendLog(EMPTY_RUN_LOG, 'one\ntwo\nthree\nfour\n', 2);
    expect(log.lines).toEqual(['three', 'four']);
    expect(log.dropped).toBe(2);
    expect(log.first).toBe(2);
  });
});
