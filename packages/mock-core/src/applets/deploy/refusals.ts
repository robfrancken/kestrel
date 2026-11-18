import { suiteError, type DeployReason, type SuiteErrorException } from '@suite/contracts';

// Every refusal of a deploy.* method carries `data.reason` (DEPLOY_REASONS), so the UI words it from its locale.

type RefusalCode = 'INVALID_INPUT' | 'NOT_FOUND' | 'DEPLOY_TARGET_INVALID';

export function refusal(
  code: RefusalCode,
  reason: DeployReason,
  message: string,
  hint?: string,
): SuiteErrorException {
  return suiteError(code, message, { data: { reason }, ...(hint === undefined ? {} : { hint }) });
}

/** A log from a byte offset, at most `maxBytes`, cut on a character boundary; `complete` once `final` and read to its end. */
export function logChunk(
  log: string,
  offset: number,
  maxBytes: number,
  final: boolean,
): { text: string; nextOffset: number; complete: boolean } {
  const bytes = new TextEncoder().encode(log);
  const start = Math.min(offset, bytes.length);
  let end = Math.min(bytes.length, start + maxBytes);
  while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return {
    text: new TextDecoder().decode(bytes.subarray(start, end)),
    nextOffset: end,
    complete: final && end >= bytes.length,
  };
}

/** The first `maxBytes` of UTF-8, cut on a character boundary. */
export function clampBytes(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let bytes = 0;
  let kept = '';
  for (const char of text) {
    bytes += encoder.encode(char).length;
    if (bytes > maxBytes) break;
    kept += char;
  }
  return kept;
}
