// Row packing (WP 5.8 plan §2.4): boxes left to right in rows no wider than `maxWidth`, each row below the tallest
// box of the one before. A box wider than a row gets a row of its own.

export interface Box {
  width: number;
  height: number;
}

export interface Packed {
  positions: { x: number; y: number }[];
  width: number;
  height: number;
}

export function packRows(boxes: readonly Box[], maxWidth: number, gap: number): Packed {
  const positions: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const box of boxes) {
    if (x > 0 && x + box.width > maxWidth) {
      x = 0;
      y += rowHeight + gap;
      rowHeight = 0;
    }
    positions.push({ x, y });
    width = Math.max(width, x + box.width);
    rowHeight = Math.max(rowHeight, box.height);
    x += box.width + gap;
  }
  return { positions, width, height: boxes.length === 0 ? 0 : y + rowHeight };
}
