import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// ssh.* (spec 02 §5.6): the hosts in ~/.ssh/config, including Included files, through @suite/ssh.
export default defineHandlers({
  'ssh.configHosts': (_params, { services }) => runtimeInternals(services).ssh.listConfigHosts(),
});
