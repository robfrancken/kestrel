import type { CommonStatusTone } from '@suite/ui-kit';

// The tone of an enum value's badge in the grid (UI-21, board NebTable): what the word says about a row's state, so
// "shipped" reads green and "pending" amber. A value that says nothing of the kind ("small", "refunded") stays grey.
const TONES: Readonly<Record<string, CommonStatusTone>> = Object.fromEntries(
  (
    [
      [
        'success',
        [
          'active',
          'approved',
          'complete',
          'completed',
          'delivered',
          'done',
          'published',
          'shipped',
          'success',
          'succeeded',
        ],
      ],
      ['warning', ['draft', 'on_hold', 'pending', 'processing', 'queued', 'review', 'waiting']],
      ['info', ['new', 'open', 'paid', 'sent']],
      ['danger', ['blocked', 'canceled', 'cancelled', 'error', 'failed', 'rejected']],
    ] as const
  ).flatMap(([tone, words]) => words.map((word) => [word, tone])),
);

export const enumTone = (value: string): CommonStatusTone => TONES[value.toLowerCase()] ?? 'neutral';
