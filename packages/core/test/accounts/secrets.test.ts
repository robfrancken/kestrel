import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import { harness, signIn, testSecrets, type Harness } from './helpers';

// Review design §3.13: tokens are encrypted at rest through main, decrypted only for a request, and memory-only
// sign-ins are never written.

let h: Harness | null = null;
const dirs: string[] = [];
afterEach(async () => {
  await h?.close();
  h = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Every byte the SQLite store wrote, the WAL included. */
function databaseBytes(dir: string): string {
  return readdirSync(dir)
    .map((file) => readFileSync(path.join(dir, file)).toString('latin1'))
    .join('');
}

describe('account secrets', () => {
  it('keeps only ciphertext in the database file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-accounts-'));
    dirs.push(dir);
    const store = createSqliteStore(path.join(dir, 'app.db'));
    h = await harness({ store });
    const id = await signIn(h);
    const pasted = await h.service.addToken({
      kind: 'github',
      host: 'github.com',
      token: 'ghp_pastedsecret',
    });
    expect(pasted.id).not.toBe(id);
    const secret = store.accountSecrets.get(pasted.id, 'accessToken');
    expect(secret?.ciphertext).toMatch(/^enc:/);
    expect(await testSecrets.decrypt(secret!)).toBe('ghp_pastedsecret');
    expect(JSON.stringify(store.accounts.list())).not.toMatch(/ghp_|ghu_|ghr_/);
    const bytes = databaseBytes(dir);
    expect(bytes).not.toContain('ghp_pastedsecret');
    expect(bytes).not.toMatch(/ghu_fake_\d|ghr_fake_\d/);
    store.close();
  });

  it('never writes a memory-only sign-in, and forgets it when the core stops', async () => {
    h = await harness();
    const id = await signIn(h, { memoryOnly: true });
    expect(h.store.accounts.list()).toEqual([]);
    expect(h.service.list()).toEqual([expect.objectContaining({ id, memoryOnly: true })]);
    expect(
      (
        await h.service.request(
          id,
          { method: 'GET', path: '/user', reason: 'api' },
          AbortSignal.timeout(5_000),
        )
      ).status,
    ).toBe(200);
    h.service.close();
    expect(h.service.list()).toEqual([]);
  });

  it('keeps the old sign-in when main refuses to encrypt the new one', async () => {
    let refuse = false;
    h = await harness({
      secrets: {
        encrypt: (plaintext) =>
          refuse ? Promise.reject(new Error('safeStorage unavailable')) : testSecrets.encrypt(plaintext),
        decrypt: (secret) => testSecrets.decrypt(secret),
      },
    });
    const first = await h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_first' });
    refuse = true;
    await expect(
      h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_second' }),
    ).rejects.toThrow();
    expect(h.service.list().map((a) => a.id)).toEqual([first.id]);
  });

  it('deletes the tokens with the account', async () => {
    h = await harness();
    const id = await signIn(h);
    await h.service.remove(id);
    expect(h.store.accountSecrets.get(id, 'accessToken')).toBeNull();
    expect(h.store.accountSecrets.get(id, 'refreshToken')).toBeNull();
    expect(() => h!.service.remove(id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});
