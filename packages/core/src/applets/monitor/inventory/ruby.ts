import type { FoundPackage } from './types';

// Monitor applet design §4.6 steps 1 and 2 (WP 16.10): Gemfile.lock's gems, ecosystem `RubyGems`. A `GEM` section's
// specs (four spaces in; six are a gem's own dependencies) are public when its remote is rubygems.org; a `GIT` or
// `PATH` section's, or another remote's, are private. A platform gem (`nokogiri (1.16.7-x86_64-linux)`) is its
// version. The lockfile doesn't say which gems are dev ones.

const RUBYGEMS = /^https?:\/\/rubygems\.org\/?$/;
const SPEC = /^ {4}([A-Za-z0-9][A-Za-z0-9._-]{0,213}) \(([^)\s]{1,160})\)$/;

/** Gemfile.lock's gems, or null when it has no sections. */
export function parseGemfileLock(text: string): FoundPackage[] | null {
  const found: FoundPackage[] = [];
  let section: string | null = null;
  let remote = '';
  let sections = 0;
  for (const line of text.split(/\r?\n/)) {
    if (/^[A-Z][A-Z ]*$/.test(line)) {
      section = line;
      remote = '';
      sections += 1;
      continue;
    }
    if (section !== 'GEM' && section !== 'GIT' && section !== 'PATH') continue;
    const remoteLine = /^ {2}remote: (\S+)$/.exec(line);
    if (remoteLine) remote = remoteLine[1] ?? '';
    const spec = SPEC.exec(line);
    if (!spec) continue;
    const version = (spec[2] ?? '').split('-')[0] ?? '';
    const privateSource = section !== 'GEM' || !RUBYGEMS.test(remote);
    found.push({ ecosystem: 'RubyGems', name: spec[1] ?? '', version, dev: false, privateSource });
  }
  return sections === 0 ? null : found;
}
