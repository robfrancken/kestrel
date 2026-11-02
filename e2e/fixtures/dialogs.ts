import { mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { test, type ElectronApplication, type Page } from '@playwright/test';
import type { OpenDirectoryGrant, OpenFileGrant, PreloadApi } from '@suite/contracts';

// Main's native file dialogs, answered by the test, and the paths the user picks in them (ROB-89, ROB-99, ROB-121).
// The core uses a file or folder only where the user chose it in one of main's dialogs, for what that dialog was for,
// and never inside the app's own folders: a SQLite file as a connection's `database`, a TLS file or SSH key as a `key`,
// a Project or code folder as a `project`, a file to `import` connections from, or (`true`) a file to read once. A test
// that drives a picker answers its dialog (stubFileDialogs); one that saves such a path through the core picks it first,
// as the user would (pathPicker): main's next dialog answers with it, the page opens that dialog, and main grants the
// pick to the core before the page gets the paths.

/**
 * A folder for the files a test picks in a file dialog, in the run's output folder. The core refuses the app's own
 * folders even for a file the user chose, and the test's `dataDir` is the app's data folder, as is any <tmp>/suite-*
 * folder to the core (ROB-89, ROB-99). Named by the test's id, not inside its own output folder, whose name holds
 * words of its title: the start page shows a SQLite connection's path beside its name, and a spec finds a connection
 * by its row's text.
 */
export function userFolder(): string {
  const info = test.info();
  const folder = path.join(info.project.outputDir, `picked-${info.testId}-${info.retry}`);
  mkdirSync(folder, { recursive: true });
  return realpathSync(folder);
}

/**
 * Answers the next native file dialogs in the main process: Electron's own dialogs can't be driven, so the test
 * replaces them. `save` is the path a save dialog returns, `open` the files an open dialog returns, `directory` the
 * folder; null cancels.
 */
export async function stubFileDialogs(
  app: ElectronApplication,
  answers: { save?: string | null; open?: string[] | null; directory?: string | null },
): Promise<void> {
  await app.evaluate(({ dialog }, stub) => {
    if (stub.save !== undefined)
      dialog.showSaveDialog = () =>
        Promise.resolve({ canceled: stub.save === null, filePath: stub.save ?? '' });
    if (stub.open !== undefined || stub.directory !== undefined)
      dialog.showOpenDialog = (...args: unknown[]) => {
        const options = args.at(-1) as { properties?: string[] };
        const paths = options.properties?.includes('openDirectory')
          ? stub.directory === null || stub.directory === undefined
            ? []
            : [stub.directory]
          : (stub.open ?? []);
        return Promise.resolve({ canceled: paths.length === 0, filePaths: paths });
      };
  }, answers);
}

/** What the user picks a path for: a file to read once (`true`), or the use of a saved path (ROB-121). */
export type PickPurpose = true | OpenFileGrant | OpenDirectoryGrant;

/** Picks `paths` for `purpose` in main's dialogs, as the user does (pathPicker). */
export type PickPaths = (purpose: PickPurpose, paths: readonly string[]) => Promise<void>;

/** Makes main's next open dialog, and only that one, answer `paths`; the one before it answers the dialogs after. */
async function answerNextOpenDialog(app: ElectronApplication, paths: readonly string[]): Promise<void> {
  await app.evaluate(
    ({ dialog }, filePaths) => {
      const previous = dialog.showOpenDialog.bind(dialog);
      dialog.showOpenDialog = () => {
        dialog.showOpenDialog = previous;
        return Promise.resolve({ canceled: false, filePaths });
      };
    },
    [...paths],
  );
}

/**
 * Picks paths in `app`'s dialogs from `page`, a window of it: files together in one open dialog, folders one directory
 * dialog each. A test's own stubFileDialogs answers its dialogs again afterwards.
 */
export function pathPicker(app: ElectronApplication, page: Page): PickPaths {
  const pickOnce = async (purpose: PickPurpose, paths: readonly string[]): Promise<void> => {
    await answerNextOpenDialog(app, paths);
    const picked = await page.evaluate((grant) => {
      const { dialogs } = (window as unknown as { suite: PreloadApi }).suite;
      return grant === 'project' || grant === 'sync'
        ? dialogs.openDirectory({ grant }).then((folder) => (folder === null ? [] : [folder]))
        : dialogs.openFile({ grant, multiple: true });
    }, purpose);
    if (JSON.stringify(picked) !== JSON.stringify(paths))
      throw new Error(`Picking ${paths.join(', ')} returned ${JSON.stringify(picked)}.`);
  };
  return async (purpose, paths) => {
    if (purpose === 'project' || purpose === 'sync')
      for (const folder of paths) await pickOnce(purpose, [folder]);
    else if (paths.length > 0) await pickOnce(purpose, paths);
  };
}
