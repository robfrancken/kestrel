import {
  SitesProjectSectionSchema,
  type RecipeSource,
  type SitesProjectSection,
  type SitesRecipeProcess,
  type SitesRecipeSuggestion,
} from '@suite/contracts';

import type { SiteProcessSetting } from '#core/store/types';
import type { ProcessTemplate } from '../detect';
import { importComposer } from './import/composer';
import { importDdev } from './import/ddev';
import { importHerd } from './import/herd';
import { importLerd } from './import/lerd';
import { importMise, importToolVersions } from './import/node';
import { importSail, readCompose } from './import/sail';
import { skippedEntry, type Imported } from './import/source';

// Local sites design §10.2 and plan §3.1.3 (WP 13.8): sites.recipe.suggest. It reads the folder's files (never runs
// them) and writes nothing: the Recipe tab shows the suggestion, and only Save to repository writes it. The sources
// fill the section key by key, the first to name a key keeping it: the user's own processes, then composer.json, the
// tools' files (herd.yml, .lerd.yaml, Sail, DDEV, mise, asdf), and detection last. A value the section refuses (a bad
// version, a 17th process) is skipped, so the suggestion always validates.

type Candidate = Omit<Imported, 'file'> & { file: string | null };

/** A process as the recipe writes it: `port` and a manual start only when they apply. */
const entryOf = (run: readonly string[], port: boolean, enabled: boolean): SitesRecipeProcess => ({
  run: [...run],
  ...(port ? { port: true } : {}),
  ...(enabled ? {} : { start: 'manual' as const }),
});

function personalSource(personal: Readonly<Record<string, SiteProcessSetting>>): Candidate {
  const processes: Record<string, SitesRecipeProcess> = {};
  for (const [key, setting] of Object.entries(personal))
    if (setting.run) processes[key] = entryOf(setting.run, setting.port === true, setting.enabled);
  return { kind: 'personal', file: null, section: { processes }, skipped: [] };
}

const detectedSource = (detected: readonly ProcessTemplate[]): Candidate => ({
  kind: 'detected',
  file: null,
  section: {
    processes: Object.fromEntries(
      detected.map((template) => [
        template.key,
        entryOf(template.argv, template.takesPort, template.enabled),
      ]),
    ),
  },
  skipped: [],
});

/** One key a source may fill: `put` gives the section with it, or null when an earlier source has it already. */
interface Slot {
  path: string;
  put: (section: SitesProjectSection) => SitesProjectSection | null;
}

function slotsOf({ php, node, docroot, processes, services, branch }: SitesProjectSection): Slot[] {
  const slots: Slot[] = [];
  for (const [key, value] of [
    ['php', php],
    ['node', node],
    ['docroot', docroot],
  ] as const)
    if (value !== undefined)
      slots.push({
        path: key,
        put: (section) => (section[key] === undefined ? { ...section, [key]: value } : null),
      });
  for (const [key, entry] of Object.entries(processes ?? {}))
    if (entry)
      slots.push({
        path: `processes.${key}`,
        put: (section) =>
          Object.hasOwn(section.processes ?? {}, key)
            ? null
            : { ...section, processes: { ...section.processes, [key]: entry } },
      });
  const compose = services?.compose;
  if (compose !== undefined)
    slots.push({
      path: 'services.compose',
      put: (section) =>
        section.services?.compose === undefined
          ? { ...section, services: { ...section.services, compose } }
          : null,
    });
  // The services to start add up: herd.yml's and Sail's, each named once.
  const start = services?.start;
  if (start !== undefined)
    slots.push({
      path: 'services.start',
      put: (section) => {
        const have = section.services?.start ?? [];
        const added = start.filter((name) => !have.includes(name));
        return added.length === 0
          ? null
          : { ...section, services: { ...section.services, start: [...have, ...added] } };
      },
    });
  for (const key of ['setup', 'build'] as const) {
    const commands = branch?.[key];
    if (commands !== undefined)
      slots.push({
        path: `branch.${key}`,
        put: (section) =>
          section.branch?.[key] === undefined
            ? { ...section, branch: { ...section.branch, [key]: commands } }
            : null,
      });
  }
  return slots;
}

const MAX_ENTRY = 256;
const MAX_ENTRIES = 64;

/** A skipped entry within the contract's bounds: a long `<what>` is shortened, its reason code kept. */
function bounded(entry: string): string {
  if (entry.length <= MAX_ENTRY) return entry;
  const reason = entry.slice(entry.lastIndexOf(': '));
  return `${entry.slice(0, MAX_ENTRY - reason.length - 1)}…${reason}`;
}

export async function suggestRecipe(
  root: string,
  detected: readonly ProcessTemplate[],
  personal: Readonly<Record<string, SiteProcessSetting>>,
): Promise<SitesRecipeSuggestion> {
  const compose = await readCompose(root);
  const composeServices =
    compose !== null && 'services' in compose ? compose.services.map((s) => s.name) : [];
  const imported = await Promise.all([
    importComposer(root, detected),
    importHerd(root, composeServices),
    importLerd(root),
    importSail(root, compose),
    importDdev(root),
    importMise(root),
    importToolVersions(root),
  ]);
  const candidates = [personalSource(personal), ...imported, detectedSource(detected)].filter(
    (candidate): candidate is Candidate => candidate !== null,
  );
  let section: SitesProjectSection = {};
  const sources: RecipeSource[] = [];
  for (const candidate of candidates) {
    const used: string[] = [];
    const skipped = [...candidate.skipped];
    for (const slot of slotsOf(candidate.section)) {
      const next = slot.put(section);
      if (next === null) continue;
      if (SitesProjectSectionSchema.safeParse(next).success) {
        section = next;
        used.push(slot.path);
      } else skipped.push(skippedEntry(slot.path, 'invalid'));
    }
    if (used.length > 0 || skipped.length > 0)
      sources.push({
        kind: candidate.kind,
        file: candidate.file,
        used,
        skipped: skipped.slice(0, MAX_ENTRIES).map(bounded),
      });
  }
  return { section, sources };
}
