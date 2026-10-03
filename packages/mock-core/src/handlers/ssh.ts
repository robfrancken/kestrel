import { FIXTURE_SSH_HOSTS } from '../fixtures/connections';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'ssh.configHosts': (_params, { mock }) =>
    mock.scenario.fixtures ? structuredClone(FIXTURE_SSH_HOSTS) : [],
});
