import { stat } from 'node:fs/promises';

import { int, text, type Run } from './run';

// Database facts for the Info tab (WP 1.3 item 7): page count and size, file size, journal mode, SQLite version.

/** `file` is null for a database that has none (a libSQL server, WP 5.7). */
export async function databaseInfo(
  run: Run,
  file: string | null,
  version: string,
): Promise<Record<string, string>> {
  const [pages] = await run('SELECT page_count, page_size FROM pragma_page_count(), pragma_page_size()');
  const [journal] = await run('PRAGMA journal_mode');
  const info: Record<string, string> = {
    'Page count': String(int(pages?.['page_count'])),
    'Page size': String(int(pages?.['page_size'])),
    'Journal mode': text(journal?.['journal_mode']),
    'SQLite version': version,
  };
  if (file !== null && file !== ':memory:') {
    const size = await stat(file).then(
      (s) => s.size,
      () => null,
    );
    if (size !== null) info['File size'] = String(size);
  }
  return info;
}
