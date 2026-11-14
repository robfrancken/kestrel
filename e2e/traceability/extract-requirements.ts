import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Extracts the requirement IDs from the specs (WP 3.2). From the suite's 00-product.md: the bullets of §4
// (`- **CONN-1** …`) and the budget rows of §6 (`| PERF-1 | … |`). From each applet design
// (`2026-10-20-<applet>-applet-design.md`, the monitor's `2026-11-14-monitor-applet-design.md`): the IDs named after
// the applet (`SITES-1`, `DEPLOY-1`…, or its own prefix: the monitor's are `MON-1`…) where the spec
// defines them, as bullets (`- **SITES-1** …`), two-column table rows (`| DEPLOY-1 | … |`) or a phase's list
// (`Phase 2: **SITES-8** run branch; …`), each with the phase it sits under. The spec folder isn't in git, so the result
// is committed as requirements.json and kept in sync by hand:
// `node e2e/traceability/extract-requirements.ts [path/to/docs/superpowers/specs]`.

export interface Requirement {
  id: string;
  /** The area heading the ID sits under: `Connections`, `Performance`… */
  area: string;
  /** The requirement's first phrase, for the matrix. */
  title: string;
  /** Its full first line. */
  text: string;
  /** An applet requirement of a phase after its first (2, 3…); absent for what is in force. */
  phase?: number;
}

export const SPECS_DIR = 'docs/superpowers/specs';

export interface RequirementSources {
  /** The suite's 00-product.md. */
  suite: string;
  /** Each applet's design, by applet id, with its IDs' prefix when that isn't the id in capitals. */
  applets: { id: string; file: string; prefix?: string }[];
}

/** The specs the requirements come from, relative to the specs folder. */
export const SOURCES: RequirementSources = {
  suite: '2026-09-30-suite/00-product.md',
  applets: [
    ...['sites', 'review', 'deploy'].map((id) => ({ id, file: `2026-10-20-${id}-applet-design.md` })),
    { id: 'monitor', file: '2026-11-14-monitor-applet-design.md', prefix: 'MON' },
  ],
};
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

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * An applet design's own requirements, in order: IDs prefixed with `prefix` (the applet's id in capitals unless said),
 * where a bullet, a two-column table row or a `Phase <n>:` list defines them. A mention elsewhere (prose, a code block,
 * a wider table) is a reference. The phase is the latest `Phase <n>` heading or list; a heading without one goes back
 * to the first.
 */
export function extractAppletRequirements(
  markdown: string,
  applet: string,
  prefix = applet.toUpperCase(),
): Requirement[] {
  const id = `${prefix}-\\d+`;
  const bullet = new RegExp(`^- \\*\\*(${id})\\*\\*\\s+(.+)$`);
  const row = new RegExp(`^\\|\\s*(${id})\\s*\\|\\s*([^|]+?)\\s*\\|\\s*$`);
  const listed = new RegExp(`\\*\\*(${id})\\*\\*\\s+([^;]+?)\\s*(?:;|\\.?$)`, 'g');
  const area = capitalized(applet);
  const requirements: Requirement[] = [];
  let phase = 1;
  let fenced = false;
  const add = (found: string, raw: string): void => {
    const text = capitalized(raw.trim());
    requirements.push({ id: found, area, title: shortTitle(text), text, ...(phase > 1 ? { phase } : {}) });
  };
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (/^#+ /.test(line)) {
      phase = Number(/\bPhase (\d+)/.exec(line)?.[1] ?? 1);
      continue;
    }
    const list = /^Phase (\d+):/.exec(line);
    if (list) {
      phase = Number(list[1]);
      for (const [, found, raw] of line.matchAll(listed)) if (found && raw) add(found, raw);
      continue;
    }
    const defined = bullet.exec(line) ?? row.exec(line);
    if (defined?.[1] && defined[2]) add(defined[1], defined[2]);
  }
  return requirements;
}

/** The suite's requirements, then each applet's; an ID defined twice is a spec error. */
export function extractAllRequirements(
  sources: RequirementSources,
  read: (file: string) => string,
): Requirement[] {
  const requirements = [
    ...extractRequirements(read(sources.suite)),
    ...sources.applets.flatMap((applet) =>
      extractAppletRequirements(read(applet.file), applet.id, applet.prefix),
    ),
  ];
  const seen = new Set<string>();
  for (const { id } of requirements) {
    if (seen.has(id)) throw new Error(`${id} is defined twice in the specs.`);
    seen.add(id);
  }
  return requirements;
}

export function readRequirements(file = REQUIREMENTS_FILE): Requirement[] {
  return JSON.parse(readFileSync(file, 'utf8')) as Requirement[];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const specs = process.argv[2] ?? SPECS_DIR;
  const requirements = extractAllRequirements(SOURCES, (file) =>
    readFileSync(path.join(specs, file), 'utf8'),
  );
  writeFileSync(REQUIREMENTS_FILE, `${JSON.stringify(requirements, null, 2)}\n`);
  console.log(
    `Wrote ${requirements.length} requirements to ${path.relative(process.cwd(), REQUIREMENTS_FILE)}.`,
  );
}
