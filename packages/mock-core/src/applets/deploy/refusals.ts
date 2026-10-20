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
