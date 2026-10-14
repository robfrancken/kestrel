import { defineFeature } from '../../shell/types';
import { networkSection } from './sections/network';

// The Network ledger (suite principles §3.4): a suite-wide feature contributing one settings section.
export default defineFeature({
  id: 'network',
  settingsSections: [networkSection],
});
