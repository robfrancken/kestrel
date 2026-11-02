import { MCP_REASONS, suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { errorText } from '../src/tools/errors';

describe('errorText', () => {
  it.each(MCP_REASONS)('has the agent’s own text for the refusal reason %s', (reason) => {
    const text = errorText(suiteError('INVALID_INPUT', 'The core’s message', { data: { reason } }));
    const first = text.split('\n')[0] ?? '';
    expect(first).not.toBe('The call failed.');
    expect(first).not.toBe('The agent bridge refused the call.');
    expect(first).not.toMatch(/\{brand\}|undefined/);
  });

  it('keeps the core’s message for tooManyRows, which carries the count', () => {
    const text = errorText(
      suiteError('INVALID_INPUT', 'The write changed more than 1000 rows, so it was rolled back', {
        data: { reason: 'tooManyRows' },
      }),
    );
    expect(text.split('\n')[0]).toMatch(/rolled back/);
    expect(text).toContain('more than 1000 rows');
  });
});
