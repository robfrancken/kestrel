import { tomlPackages, tomlString } from './toml';
import { INVENTORY_PACKAGES_MAX, type FoundPackage } from './types';

// Monitor applet design §4.6 steps 1 and 2 (WP 16.10): Cargo.lock's crates, ecosystem `crates.io`. A crate with no
// `source` is the project's own (a workspace member) and isn't listed; one from crates.io's index is public; one from
// git or another registry is private. Cargo.lock doesn't say which crates are dev ones.

const CRATES_IO = new Set([
  'registry+https://github.com/rust-lang/crates.io-index',
  'sparse+https://index.crates.io/',
]);

/** Cargo.lock's crates, or null when it has none. */
export function parseCargoLock(text: string): FoundPackage[] | null {
  const tables = tomlPackages(text, INVENTORY_PACKAGES_MAX);
  if (tables.length === 0) return null;
  return tables.flatMap(({ fields }) => {
    const name = tomlString(fields['name']);
    const version = tomlString(fields['version']);
    const source = tomlString(fields['source']);
    if (name === null || version === null || source === null) return [];
    return [{ ecosystem: 'crates.io', name, version, dev: false, privateSource: !CRATES_IO.has(source) }];
  });
}
