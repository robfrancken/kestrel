import { exportLedger } from '../egress/export';
import { ledgerEntries } from '../egress/ledger';
import { defineHandlers } from '../server/handlers';

// egress.* (suite principles §3.4): Settings → Network reads the ledger, and Export writes it to the file the user
// chose.
export default defineHandlers({
  'egress.ledger': (_params, { services }) => ledgerEntries(services),
  'egress.export': async ({ filePath }, { services }) =>
    exportLedger(await ledgerEntries(services), filePath),
});
