import path from 'node:path';

import { suiteError, type ConnectionDraft } from '@suite/contracts';

import { CandidateList, emptyDraft, flag, hop, isRecord, parsePropertyList, port, text } from './common';
import { readSourceFile } from './source-file';
import type { ImportEnvironment, Importer, ImportResult } from './types';

// Sequel Ace (macOS only, MySQL and MariaDB). Written against Sequel Ace 4.x and 5.x. To be confirmed against real
// data at checkpoint C2.
//
// ~/Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist:
//   { "Favorites Root": { Name, Children: [favorite | group] } }, a group being { Name, Children: [...] }.
//   A favorite: id, name, type (0 TCP/IP, 1 socket, 2 SSH), host, port (string), user, database, socket,
//   sshHost, sshPort, sshUser, sshKeyLocationEnabled, sshKeyLocation,
//   useSSL, sslCACertFileLocation(Enabled), sslCertificateFileLocation(Enabled), sslKeyFileLocation(Enabled),
//   colorIndex (-1 none, 0 red … 6 gray).
// Passwords are in the macOS keychain and are never imported: they are set to 'ask'. The server's flavour isn't
// recorded, so every favorite is imported as MySQL (the same driver serves MariaDB).

const SOURCE = 'sequelAce';
const LABEL = 'Sequel Ace';

const COLORS = ['#E5484D', '#F76B15', '#FFC53D', '#30A46C', '#0090FF', '#8E4EC6', '#8B8D98'];

/** A file option that counts only when its "Enabled" flag is set. */
const enabledFile = (favorite: Record<string, unknown>, key: string): string | null =>
  flag(favorite[`${key}Enabled`]) ? text(favorite[key]) : null;

function mapFavorite(favorite: Record<string, unknown>, warnings: string[]): ConnectionDraft {
  const draft = emptyDraft(text(favorite['name']) ?? text(favorite['host']) ?? 'Connection', 'mysql');
  const colorIndex = typeof favorite['colorIndex'] === 'number' ? favorite['colorIndex'] : -1;
  draft.color = COLORS[colorIndex] ?? null;
  draft.user = text(favorite['user']);
  draft.database = text(favorite['database']);
  const type = typeof favorite['type'] === 'number' ? favorite['type'] : 0;
  if (type === 1) {
    draft.socketPath = text(favorite['socket']);
  } else {
    if (type !== 0 && type !== 2) warnings.push(`Unknown connection type ${type}; imported as TCP/IP.`);
    draft.host = text(favorite['host']);
    draft.port = port(favorite['port']);
  }
  if (type === 2) {
    const keyFile = enabledFile(favorite, 'sshKeyLocation');
    draft.ssh = {
      hops: [
        hop({
          host: text(favorite['sshHost']),
          port: port(favorite['sshPort']),
          user: text(favorite['sshUser']),
          auth: keyFile === null ? 'auto' : 'key',
          keyFile,
        }),
      ],
    };
  }
  if (flag(favorite['useSSL']))
    draft.ssl = {
      mode: 'require',
      caFile: enabledFile(favorite, 'sslCACertFileLocation'),
      certFile: enabledFile(favorite, 'sslCertificateFileLocation'),
      keyFile: enabledFile(favorite, 'sslKeyFileLocation'),
    };
  return draft;
}

export const sequelAce: Importer = {
  source: SOURCE,
  label: LABEL,
  readsSecrets: false,

  defaultPath(env: ImportEnvironment): string | null {
    if (env.platform !== 'darwin') return null;
    return path.join(
      env.home,
      'Library',
      'Containers',
      'com.sequel-ace.sequel-ace',
      'Data',
      'Library',
      'Application Support',
      'Sequel Ace',
      'Data',
      'Favorites.plist',
    );
  },

  async read(file: string): Promise<ImportResult> {
    const parsed = parsePropertyList(await readSourceFile(file), path.basename(file));
    const root = isRecord(parsed) ? parsed['Favorites Root'] : undefined;
    if (!isRecord(root))
      throw suiteError('INVALID_INPUT', `${path.basename(file)} is not a Sequel Ace favorites file`);

    const list = new CandidateList();
    const walk = (children: unknown, folders: string[]): void => {
      if (!Array.isArray(children)) return;
      children.forEach((child, index) => {
        if (!isRecord(child)) return;
        if (Array.isArray(child['Children'])) {
          walk(child['Children'], [...folders, text(child['Name']) ?? 'Group']);
          return;
        }
        const warnings: string[] = [];
        const draft = mapFavorite(child, warnings);
        list.add({
          source: SOURCE,
          folders,
          id: text(child['id']) ?? `${folders.join('/')}#${index}`,
          draft,
          warnings,
        });
      });
    };
    walk(root['Children'], []);
    return list;
  },
};
