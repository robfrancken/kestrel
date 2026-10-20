import type { MockAppletSetup } from '#mock-core/runtime/state';
import { seedDeploy } from './fixtures';

// The deploy applet's state set-up: nothing is persisted (runs and the fake Servers live in memory, like the code
// applet's run history); the `deploy` scenario seeds its fixtures on every load.

const setupDeploy: MockAppletSetup = (mock) => {
  if (mock.scenario.deploy) seedDeploy(mock);
};

export default setupDeploy;
