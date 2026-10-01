import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

// better-sqlite3 13 ships N-API prebuilds, so the same binary loads in Node (here) and in Electron (the app).
describe('better-sqlite3', () => {
  it('opens an in-memory database', () => {
    const db = new Database(':memory:');
    const row = db.prepare('select sqlite_version() as version').get() as { version: string };
    db.close();
    expect(row.version).toMatch(/^3\.\d+\.\d+$/);
  });
});
