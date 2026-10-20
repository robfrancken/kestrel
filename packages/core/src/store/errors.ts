import { suiteError } from '@suite/contracts';

// Errors both stores throw the same way.

export const folderTaken = (rootPath: string) =>
  suiteError('PROJECT_FOLDER_TAKEN', `Another Project already uses the folder ${rootPath}`);

export const notFound = (what: 'Project' | 'Server' | 'Scratchpad' | 'Site', id: string) =>
  suiteError('NOT_FOUND', `No ${what} with id ${id}`);
