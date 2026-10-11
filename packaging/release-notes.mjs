// Release notes from Conventional Commit PR titles (WP 3.4 item 5.2), and the short "What's new" excerpt the app
// shows after an update (apps/desktop/build/whats-new.md). The release workflow runs:
//
//   node packaging/release-notes.mjs --from <previous tag> --to <tag> --notes notes.md [--whats-new <file>]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const TITLE = /^(\w+)(?:\(([^)]+)\))?!?: (.+)$/;
const GROUPS = [
  { heading: 'Features', types: ['feat'] },
  { heading: 'Fixes', types: ['fix', 'perf'] },
];
const OTHER = 'Other changes';

/**
 * Groups the Conventional Commit titles found in `git log --first-parent --format=%s%n%b` output (merge commits
 * carry the PR title in their body, squash merges in their subject). Lines that aren't titles are skipped.
 */
export function releaseNotes(gitLog) {
  const sections = new Map([...GROUPS.map((group) => [group.heading, []]), [OTHER, []]]);
  for (const line of gitLog.split(/\r?\n/)) {
    const match = TITLE.exec(line.trim());
    if (!match) continue;
    const [, type, scope, text] = match;
    // A `perf(scope)` title is a fix; `test(perf)` is not, so the type alone decides.
    const heading = GROUPS.find((group) => group.types.includes(type))?.heading ?? OTHER;
    sections.get(heading).push(scope ? `- **${scope}:** ${text}` : `- ${text}`);
  }
  const blocks = [...sections].filter(([, items]) => items.length > 0);
  if (blocks.length === 0) return 'No changes.\n';
  return `${blocks.map(([heading, items]) => `## ${heading}\n\n${items.join('\n')}\n`).join('\n')}`;
}

/** Features and fixes as a plain list for the What's new dialog, at most `max` items; null when there are none. */
export function whatsNewExcerpt(notes, max = 12) {
  const items = [];
  let keep = false;
  for (const line of notes.split('\n')) {
    if (line.startsWith('## ')) keep = GROUPS.some((group) => line === `## ${group.heading}`);
    else if (keep && line.startsWith('- ')) {
      const text = line
        .slice(2)
        .replace(/^\*\*[^*]+:\*\* /, '')
        .replace(/\s*\((?:WP [^)]*|#\d+)\)\s*$/, '');
      items.push(`- ${text.charAt(0).toUpperCase()}${text.slice(1)}`);
    }
  }
  if (items.length === 0) return null;
  const shown = items.slice(0, max);
  if (items.length > max) shown.push(`…and ${items.length - max} more.`);
  return `${shown.join('\n')}\n`;
}

function main() {
  const { values } = parseArgs({
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      notes: { type: 'string' },
      'whats-new': { type: 'string' },
    },
  });
  if (!values.to || !values.notes)
    throw new Error('Usage: release-notes.mjs [--from <tag>] --to <tag> --notes <file> [--whats-new <file>]');
  const range = values.from ? `${values.from}..${values.to}` : values.to;
  const log = execFileSync('git', ['log', '--first-parent', '--format=%s%n%b', range], { encoding: 'utf8' });
  const notes = releaseNotes(log);
  writeFileSync(values.notes, notes);
  const excerpt = whatsNewExcerpt(notes);
  if (values['whats-new'] && excerpt) writeFileSync(values['whats-new'], excerpt);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
