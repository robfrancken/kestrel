import { describe, expect, it } from 'vitest';

import { releaseRoots, tailParts, type TailPart } from '../composables/frames';

// Deploy Phase 2 plan PR 7 (§3.8, §4.1 row 7): a failed tail's PHP stack frames become links into the user's editor,
// but only frames under the failed run's own release folder, matched by a strict pattern. Everything else stays text.

const ID = '20261024-101500-abc1234';
const OTHER = '20261023-090000-def5678';
const ROOT = `/var/www/shop/releases/${ID}`;

const run = (fields: Partial<Parameters<typeof releaseRoots>[0]> = {}) => ({
  strategy: 'releases' as const,
  path: '/var/www/shop',
  releaseId: ID,
  servers: [],
  ...fields,
});

const frames = (parts: TailPart[]) => parts.flatMap((part) => (part.frame === null ? [] : [part.frame]));
const joined = (parts: TailPart[]) => parts.map((part) => part.text).join('');

describe('the release roots', () => {
  it('is the run’s release folder for the releases strategy', () => {
    expect(releaseRoots(run())).toEqual([ROOT]);
  });

  it('is the deploy path itself for the script strategy', () => {
    expect(releaseRoots(run({ strategy: 'script', releaseId: null }))).toEqual(['/var/www/shop']);
  });

  it('is nothing before the run has a release', () => {
    expect(releaseRoots(run({ releaseId: null }))).toEqual([]);
  });

  it('adds each Server’s own release, once', () => {
    const servers = [{ releaseId: ID }, { releaseId: OTHER }, { releaseId: null }] as Parameters<
      typeof releaseRoots
    >[0]['servers'];
    expect(releaseRoots(run({ servers }))).toEqual([ROOT, `/var/www/shop/releases/${OTHER}`]);
  });
});

describe('the failed tail’s frames', () => {
  it('links Laravel’s path:line form', () => {
    const tail = `   at ${ROOT}/app/Http/Controllers/OrderController.php:42\n`;
    const parts = tailParts(tail, [ROOT]);
    expect(frames(parts)).toEqual([
      { path: `${ROOT}/app/Http/Controllers/OrderController.php`, line: 42, root: ROOT },
    ]);
    expect(parts.map((part) => part.text)).toEqual([
      '   at ',
      `${ROOT}/app/Http/Controllers/OrderController.php:42`,
      '\n',
    ]);
  });

  it('links the “path line n” form, and PHP’s own “on line n”', () => {
    const tail = [
      `In ${ROOT}/vendor/laravel/framework/src/Illuminate/Database/Connection.php line 825:`,
      `PHP Fatal error:  Uncaught Error in ${ROOT}/app/Models/Order.php on line 17`,
    ].join('\n');
    expect(frames(tailParts(tail, [ROOT]))).toEqual([
      {
        path: `${ROOT}/vendor/laravel/framework/src/Illuminate/Database/Connection.php`,
        line: 825,
        root: ROOT,
      },
      { path: `${ROOT}/app/Models/Order.php`, line: 17, root: ROOT },
    ]);
  });

  it('ignores paths outside the release', () => {
    const tail = [
      `/var/www/shop/releases/${OTHER}/app/Order.php:3`,
      '/var/www/shop/shared/storage/framework/views/abc.php:9',
      '/usr/share/php/PEAR.php:12',
      `/var/www/shop/releases/${ID}-old/app/Order.php:4`,
      `${ROOT}.php:5`,
    ].join('\n');
    expect(frames(tailParts(tail, [ROOT]))).toEqual([]);
  });

  it('never links a path with a . or .. segment, nor line 0', () => {
    const tail = [
      `${ROOT}/../../../../etc/passwd.php:1`,
      `${ROOT}/./app/Order.php:2`,
      `${ROOT}/app/Order.php:0`,
    ].join('\n');
    expect(frames(tailParts(tail, [ROOT]))).toEqual([]);
  });

  it('keeps the script strategy’s frames under its path only', () => {
    const tail = '/var/www/shop/app/Order.php:7 /var/www/shopping/app/Order.php:8';
    expect(frames(tailParts(tail, ['/var/www/shop']))).toEqual([
      { path: '/var/www/shop/app/Order.php', line: 7, root: '/var/www/shop' },
    ]);
  });

  it('keeps every character of the tail, in order', () => {
    const tail = `npm ERR! code 1\n  at ${ROOT}/app/A.php:1, ${ROOT}/app/B.php line 2\nexit`;
    const parts = tailParts(tail, [ROOT]);
    expect(joined(parts)).toBe(tail);
    expect(frames(parts).map((frame) => frame.line)).toEqual([1, 2]);
  });

  it('is all text without a release root', () => {
    const tail = `${ROOT}/app/A.php:1`;
    expect(tailParts(tail, [])).toEqual([{ text: tail, frame: null }]);
  });
});
