import { writeFileSync } from 'node:fs';
import path from 'node:path';

import type { ExternalSource } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { importEnvironment } from '../../src/importers/paths';
import { detectSources, readSource } from '../../src/importers/registry';
import type { ImportEnvironment } from '../../src/importers/types';
import { beekeeperDb, fixture, place, tempDir } from './helpers';

const TABLEPLUS = fixture('tableplus', 'Connections.plist');
const DBEAVER = fixture('dbeaver', 'data-sources.json');
const SEQUEL_ACE = fixture('sequel-ace', 'Favorites.plist');

/** Where each source keeps its data, relative to the home directory, per OS (null = the app doesn't run there). */
const LOCATIONS: Record<'darwin' | 'linux' | 'win32', Record<ExternalSource, string | null>> = {
  darwin: {
    tableplus: 'Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist',
    dbeaver: 'Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    beekeeper: 'Library/Application Support/beekeeper-studio/app.db',
    sequelAce:
      'Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist',
  },
  linux: {
    tableplus: null,
    dbeaver: '.local/share/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    beekeeper: '.config/beekeeper-studio/app.db',
    sequelAce: null,
  },
  win32: {
    tableplus: 'AppData/Roaming/com.tinyapp.TablePlus/Data/Connections.json',
    dbeaver: 'AppData/Roaming/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    beekeeper: 'AppData/Roaming/beekeeper-studio/app.db',
    sequelAce: null,
  },
};

const COUNTS: Record<ExternalSource, number> = { tableplus: 5, dbeaver: 5, beekeeper: 6, sequelAce: 5 };

/** A home directory holding every source that runs on `platform`, at its default location. */
function homeWithEverything(platform: keyof typeof LOCATIONS): ImportEnvironment {
  const home = tempDir();
  const where = LOCATIONS[platform];
  for (const [source, relative] of Object.entries(where) as [ExternalSource, string | null][]) {
    if (relative === null) continue;
    const target = path.join(home, relative);
    if (source === 'beekeeper') beekeeperDb(target);
    else if (source === 'tableplus' && target.endsWith('.json')) {
      place(TABLEPLUS, target);
      writeFileSync(target, JSON.stringify(Array(5).fill({ Driver: 'MySQL' })));
    } else place({ tableplus: TABLEPLUS, dbeaver: DBEAVER, sequelAce: SEQUEL_ACE }[source], target);
  }
  return { home, platform };
}

describe('detection', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    it(`finds each source at its default location on ${platform}, using the injected home`, async () => {
      const env = homeWithEverything(platform);
      const sources = await detectSources(env);
      expect(sources.map((s) => s.source)).toEqual(['tableplus', 'dbeaver', 'beekeeper', 'sequelAce']);
      for (const found of sources) {
        const relative = LOCATIONS[platform][found.source];
        if (relative === null)
          expect(found).toEqual({ source: found.source, found: false, path: null, count: null });
        else
          expect(found).toEqual({
            source: found.source,
            found: true,
            path: path.join(env.home, relative),
            count: COUNTS[found.source],
          });
      }
    });
  }

  it('finds nothing in an empty home', async () => {
    const sources = await detectSources({ home: tempDir(), platform: 'darwin' });
    expect(sources.every((s) => !s.found && s.path === null && s.count === null)).toBe(true);
  });

  it('reports a source whose file is unreadable as found without a count', async () => {
    const home = tempDir();
    place(fixture('dbeaver', 'malformed.txt'), path.join(home, LOCATIONS.linux.dbeaver ?? ''));
    const dbeaver = (await detectSources({ home, platform: 'linux' })).find((s) => s.source === 'dbeaver');
    expect(dbeaver).toMatchObject({ found: true, count: null });
  });

  it('reads a source from its default location when no path is given, and NOT_FOUND when there is none', async () => {
    const env = homeWithEverything('darwin');
    expect((await readSource(env, 'sequelAce', undefined, false)).candidates).toHaveLength(5);
    await expect(
      readSource({ home: tempDir(), platform: 'darwin' }, 'dbeaver', undefined, false),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reads a source from a chosen file', async () => {
    const result = await readSource({ home: tempDir(), platform: 'linux' }, 'dbeaver', DBEAVER, false);
    expect(result.candidates).toHaveLength(5);
  });

  it('takes the home directory and platform from the environment, falling back to the real ones', () => {
    expect(importEnvironment({ SUITE_IMPORT_HOME: '/fake/home', SUITE_IMPORT_PLATFORM: 'win32' })).toEqual({
      home: '/fake/home',
      platform: 'win32',
    });
    expect(importEnvironment({}).platform).toBe(process.platform);
    expect(importEnvironment({}).home).not.toBe('');
  });
});
