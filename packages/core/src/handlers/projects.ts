import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// projects.* (suite integration design §4.1), onto the projects service.
export default defineHandlers({
  'projects.list': (_params, { services }) => runtimeInternals(services).projects.list(),
  'projects.get': ({ projectId }, { services }) => runtimeInternals(services).projects.get(projectId),
  'projects.detect': ({ rootPath }, { services }) => runtimeInternals(services).projects.detect(rootPath),
  'projects.create': ({ rootPath, name }, { services }) =>
    runtimeInternals(services).projects.create(name === undefined ? { rootPath } : { rootPath, name }),
  'projects.update': ({ projectId, patch }, { services }) =>
    runtimeInternals(services).projects.update(projectId, patch),
  'projects.remove': ({ projectId }, { services }) => runtimeInternals(services).projects.remove(projectId),
  'projects.writeFile': ({ projectId }, { services }) =>
    runtimeInternals(services).projects.writeFile(projectId),
  'projects.link': (ref, { services }) => runtimeInternals(services).projects.link(ref),
  'projects.unlink': (ref, { services }) => runtimeInternals(services).projects.unlink(ref),
  'projects.resolve': ({ projectId, environmentKey }, { services }) =>
    runtimeInternals(services).projects.resolve(projectId, environmentKey),
});
