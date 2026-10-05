import '@suite/ui-kit/styles.css';

import { mountApp } from './index';

// `pnpm dev:web`: the app in a browser against the mock core (spec 03 §13). Pick a fixture set with ?scenario=.
void mountApp('#app');
