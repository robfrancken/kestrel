import { describe, expect, it } from 'vitest';

import type { CommandDefinition } from '#app/shell/types';
import { rankCommands } from '../commands';

// The command palette's filter (WP 0.4 item 7): a fuzzy match on the category and title, then, below every title
// match, the command's keywords, the other words people search for it by ("dump" for Back up…).

const STRINGS: Record<string, string> = {
  'c.transfer': 'Transfer',
  'c.query': 'Query',
  'backup.title': 'Back up…',
  'backup.keywords': 'dump, backup, pg_dump, mysqldump, export database',
  'restore.title': 'Restore…',
  'restore.keywords': 'load dump, import dump, pg_restore',
  'run.title': 'Run dump statement',
  'format.title': 'Format SQL',
};
const t = (key: string): string => STRINGS[key] ?? key;

const command = (
  id: string,
  extra: Partial<CommandDefinition<unknown>> = {},
): CommandDefinition<unknown> => ({
  id,
  title: `${id}.title`,
  run: () => undefined,
  ...extra,
});

const COMMANDS = [
  command('backup', { category: 'c.transfer', keywords: 'backup.keywords' }),
  command('restore', { category: 'c.transfer', keywords: 'restore.keywords' }),
  command('run', { category: 'c.query' }),
  command('format', { category: 'c.query' }),
];
const ids = (query: string): string[] => rankCommands(COMMANDS, query, t).map((r) => r.command.id);

describe('rankCommands', () => {
  it('lists every command by category, then title, for an empty query', () => {
    expect(ids('')).toEqual(['format', 'run', 'backup', 'restore']);
  });

  it("finds a command by a keyword its title doesn't match", () => {
    expect(ids('pg_dump')).toEqual(['backup']);
    expect(ids('mysqldump')).toEqual(['backup']);
    expect(ids('export database')).toEqual(['backup']);
    expect(ids('load dump')).toEqual(['restore']);
    expect(ids('import dump')).toEqual(['restore']);
  });

  it('matches a keyword from the start of one of its words, case-insensitively', () => {
    expect(ids('Export Data')).toEqual(['backup']);
    expect(ids('database')).toEqual(['backup']);
    // Not from the middle of a word: "base" is in "database".
    expect(ids('base')).toEqual([]);
  });

  it('ranks title matches first, then keywords, the closer keyword first', () => {
    // "Run dump statement" matches by its title; Back up… has the keyword "dump", Restore… "load dump".
    expect(ids('dump')).toEqual(['run', 'backup', 'restore']);
  });

  it('keeps the title score for a command that matches by its title too', () => {
    const [first] = rankCommands(COMMANDS, 'back', t);
    expect(first).toMatchObject({ title: 'Back up…', category: 'Transfer' });
    expect(ids('back')).toEqual(['backup']);
  });
});
