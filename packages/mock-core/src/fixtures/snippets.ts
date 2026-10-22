import type { SnippetFile } from '@suite/contracts';

// The snippet file the mock reads from a path it never wrote (WP 5.13): six snippets for the import dialog and the
// panel's screenshots, and one entry without a body, which snippets.readFile skips and counts.

const FIXTURE_FILE: SnippetFile = {
  version: 1,
  snippets: [
    {
      name: 'Select all',
      prefix: 'selall',
      description: 'Every column of a table, limited',
      body: 'SELECT * FROM ${1:table} LIMIT ${2:100};',
    },
    {
      name: 'Count rows',
      prefix: 'count',
      description: 'How many rows match',
      body: 'SELECT count(*) FROM ${1:table} WHERE ${2:condition};',
    },
    {
      name: 'Recent orders',
      prefix: 'recent',
      description: "A customer's latest orders, by a query parameter",
      body: 'SELECT id, total, created_at\nFROM orders\nWHERE customer_id = :customer_id\nORDER BY created_at DESC\nLIMIT ${1:20};',
    },
    {
      name: 'Insert row',
      prefix: 'ins',
      description: '',
      body: 'INSERT INTO ${1:table} (${2:columns})\nVALUES (${3:values});',
    },
    {
      name: 'Update by id',
      prefix: 'upd',
      description: 'One row, by its key',
      body: 'UPDATE ${1:table}\nSET ${2:column} = ${3:value}\nWHERE id = ${4:id};',
    },
    {
      name: 'Join',
      prefix: null,
      description: 'From the panel only',
      body: 'SELECT *\nFROM ${1:a}\nJOIN ${2:b} ON ${2:b}.${3:a_id} = ${1:a}.id;',
    },
  ],
};

/** The fixture's text, with an entry that has no body appended. */
export const MOCK_SNIPPET_FILE = JSON.stringify({
  ...FIXTURE_FILE,
  snippets: [...FIXTURE_FILE.snippets, { name: 'No body' }],
});
