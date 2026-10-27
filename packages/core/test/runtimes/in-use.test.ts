import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { claimRuntime, runtimeClaimed } from '#core/runtimes';

// The follow-up to #340: what runs a runtime's binary outside `sites` (a `code` run) claims it here while it runs, so
// a managed runtime's folder isn't removed under it.

const root = path.resolve('/data/runtimes/php/8.4.23');
const binary = path.join(root, 'bin', 'php');

describe('runtime claims', () => {
  it('hold a folder while a binary inside it is claimed, and let it go on release', () => {
    expect(runtimeClaimed(root)).toBe(false);
    const release = claimRuntime(binary);
    expect(runtimeClaimed(root)).toBe(true);
    expect(runtimeClaimed(path.dirname(root))).toBe(true); // the kind's folder holds it too
    release();
    expect(runtimeClaimed(root)).toBe(false);
  });

  it('count each claim, and a second release of one lets go of nothing more', () => {
    const first = claimRuntime(binary);
    const second = claimRuntime(binary);
    first();
    first();
    expect(runtimeClaimed(root)).toBe(true);
    second();
    expect(runtimeClaimed(root)).toBe(false);
  });

  it('never hold a sibling whose name starts the same, another folder, or the binary as a folder', () => {
    const release = claimRuntime(binary);
    expect(runtimeClaimed(`${root}-old`)).toBe(false);
    expect(runtimeClaimed(path.resolve('/data/runtimes/node'))).toBe(false);
    expect(runtimeClaimed(binary)).toBe(false);
    release();
  });

  it('hold a folder for a binary under a name that starts with two dots', () => {
    const release = claimRuntime(path.join(root, '..bin', 'php'));
    expect(runtimeClaimed(root)).toBe(true);
    release();
  });
});
