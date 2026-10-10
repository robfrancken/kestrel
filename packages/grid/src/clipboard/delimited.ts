// Delimited clipboard text into a matrix (WP 1.9 item 7), shared by TSV and CSV. Rows end at LF, CRLF or CR;
// one trailing line break (spreadsheets add it) is dropped. A cell is quoted only when it starts with a quote:
// inside it, delimiters and line breaks are text and "" is a quote. Quotes anywhere else are text, so plain
// TSV such as `5" screen` survives; text after a closing quote is kept, and an unterminated quote runs to the
// end.

export function parseDelimited(text: string, delimiter: string): string[][] {
  if (text === '') return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let i = 0;
  const n = text.length;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = '';
  };
  while (i < n) {
    if (cell === '' && text[i] === '"') {
      // A quoted cell: read to the closing quote.
      i++;
      while (i < n) {
        const ch = text[i]!;
        if (ch === '"') {
          if (text[i + 1] === '"') {
            cell += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        cell += ch;
        i++;
      }
      continue;
    }
    const ch = text[i]!;
    if (ch === delimiter) {
      row.push(cell);
      cell = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
      endRow();
      if (i === n) return rows;
    } else {
      cell += ch;
      i++;
    }
  }
  endRow();
  return rows;
}
