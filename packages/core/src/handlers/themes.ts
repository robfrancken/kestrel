import path from 'node:path';

import { pathGrantsOf } from '../files';
import { defineHandlers } from '../server/handlers';
import { importTheme } from '../themes/import';
import { themesOf } from '../themes/service';

// themes.* (theming design §5), onto the themes service; import reads the file chosen in the open dialog (ROB-99) and
// writes nothing.
export default defineHandlers({
  'themes.list': (_params, { services }) => themesOf(services).list(),
  'themes.get': ({ id }, { services }) => themesOf(services).get(id),
  // The importer picks the format by the name the user chose and opens only a regular file, so it gets that path as
  // the check resolved it: the raw one could hold `link/..`, which the system resolves through the link (review of
  // #102).
  'themes.import': async ({ path: file, pick }, { services }) => {
    await pathGrantsOf(services).require(file, 'read');
    return importTheme(path.resolve(file), pick);
  },
  'themes.save': ({ theme, fileName, overwrite }, { services }) =>
    themesOf(services).save(theme, fileName, overwrite),
  'themes.remove': ({ id }, { services }) => themesOf(services).remove(id),
  'themes.reveal': (_params, { services }) => themesOf(services).reveal(),
});
