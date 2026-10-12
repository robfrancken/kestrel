import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Extracts the requirement IDs from 00-product.md (WP 3.2): the bullets of §4 (`- **CONN-1** …`) and the budget rows
// of §6 (`| PERF-1 | … |`). The spec folder isn't in git, so the result is committed as requirements.json and kept in
// sync by hand: `node e2e/traceability/extract-requirements.ts [path/to/00-product.md]`.

export interface Requirement {
  id: string;
  /** The area heading the ID sits under: `Connections`, `Performance`… */
  area: string;
  /** The requirement's first phrase, for the matrix. */
  title: string;
  /** Its full first line. */
  text: string;
}

export const DEFAULT_SOURCE = 'docs/superpowers/specs/2026-09-30-suite/00-product.md';
export const REQUIREMENTS_FILE = path.join(import.meta.dirname, 'requirements.json');

/** The first phrase of a requirement: up to its first colon, sentence end or bracket. */
function shortTitle(text: string): string {
  const match = /^(.+?)(?::\s|:$|\.\s|\.$|\s\(|$)/.exec(text);
  return (match?.[1] ?? text).trim();
}

export function extractRequirements(markdown: string): Requirement[] {
  const requirements: Requirement[] = [];
  let section = '';
  let area = '';
  for (const line of markdown.split('\n')) {
    const heading = /^## (\d+)\./.exec(line);
    if (heading) {
      section = heading[1] ?? '';
      area = section === '6' ? 'Performance' : '';
      continue;
    }
    const sub = /^### (.+?) \([A-Z]+\)\s*$/.exec(line);
    if (sub && section === '4') {
      area = sub[1] ?? '';
      continue;
    }
    if (section === '4') {
      const bullet = /^- \*\*([A-Z]+-\d+)\*\*\s+(.+)$/.exec(line);
      if (bullet?.[1] && bullet[2]) {
        const text = bullet[2].trim();
        requirements.push({ id: bullet[1], area, title: shortTitle(text), text });
      }
    } else if (section === '6') {
      const row = /^\|\s*([A-Z]+-\d+)\s*\|\s*(.+?)\s*\|\s*$/.exec(line);
      if (row?.[1] && row[2])
        requirements.push({ id: row[1], area, title: shortTitle(row[2]), text: row[2] });
    }
  }
  return requirements;
}

export function readRequirements(file = REQUIREMENTS_FILE): Requirement[] {
  return JSON.parse(readFileSync(file, 'utf8')) as Requirement[];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const source = process.argv[2] ?? DEFAULT_SOURCE;
  const requirements = extractRequirements(readFileSync(source, 'utf8'));
  writeFileSync(REQUIREMENTS_FILE, `${JSON.stringify(requirements, null, 2)}\n`);
  console.log(
    `Wrote ${requirements.length} requirements to ${path.relative(process.cwd(), REQUIREMENTS_FILE)}.`,
  );
}
