import { defineHandlers } from '../server/handlers';
import { importTheme } from '../themes/import';
import { themesOf } from '../themes/service';

// themes.* (theming design §5), onto the themes service; import reads the chosen file and writes nothing.
export default defineHandlers({
  'themes.list': (_params, { services }) => themesOf(services).list(),
  'themes.get': ({ id }, { services }) => themesOf(services).get(id),
  'themes.import': ({ path, pick }) => importTheme(path, pick),
  'themes.save': ({ theme, fileName, overwrite }, { services }) =>
    themesOf(services).save(theme, fileName, overwrite),
  'themes.remove': ({ id }, { services }) => themesOf(services).remove(id),
  'themes.reveal': (_params, { services }) => themesOf(services).reveal(),
});
