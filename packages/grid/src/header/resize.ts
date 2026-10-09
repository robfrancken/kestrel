import { MIN_COLUMN_WIDTH } from '../columns';

// Column resize (WP 1.9 item 3): the width while the handle is dragged from `startX` to `x`.
export function resizedWidth(startWidth: number, startX: number, x: number): number {
  return Math.max(MIN_COLUMN_WIDTH, Math.round(startWidth + x - startX));
}
