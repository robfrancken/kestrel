import type {} from '#core/store/sqlite/raw';

// The PHP files of {brand}'s capture hook (capture and snapshot design §4.3, WP 13.20c), shipped inside the bundle as
// text through Vite's `?raw`, as the code loader is. query-facts.php is shared with the code loader (§15).

const SOURCES = import.meta.glob<string>('./*.php', { eager: true, query: '?raw', import: 'default' });

/** Each file by its name: `prepend.php`, `query-facts.php`, … */
export const CAPTURE_PHP_SOURCES: ReadonlyMap<string, string> = new Map(
  Object.entries(SOURCES).map(([file, text]) => [file.replace(/^\.\//, ''), text]),
);

const factsSource = CAPTURE_PHP_SOURCES.get('query-facts.php');
if (factsSource === undefined) throw new Error('The PHP query facts are missing from the bundle');

/** query-facts.php without its opening tag, ready for eval before the code loader. */
export const QUERY_FACTS_BODY = factsSource.replace(/^\s*<\?php\b/, '');
