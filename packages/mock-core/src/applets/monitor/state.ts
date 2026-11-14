import type { MockAppletSetup } from '#mock-core/runtime/state';
import { seedMonitor } from './fixtures';

// The monitor applet's state set-up: nothing is persisted (what the checks read lives in memory, like the deploy
// applet's runs); a monitor scenario seeds its servers on every load.

const setupMonitor: MockAppletSetup = (mock) => {
  if (mock.scenario.monitor) seedMonitor(mock, mock.scenario.monitor);
};

export default setupMonitor;
