import { exportLedger } from '../egress/export';
import { ledgerEntries } from '../egress/ledger';
import { pathGrantsOf } from '../files';
import { defineHandlers } from '../server/handlers';

// egress.* (suite principles §3.4): Settings → Network reads the ledger, and Export writes it to the file the user
// chose in the save dialog (ROB-99).
export default defineHandlers({
  'egress.ledger': (_params, { services }) => ledgerEntries(services),
  'egress.export': async ({ filePath }, { services }) => {
    const target = await pathGrantsOf(services).require(filePath, 'write');
    return exportLedger(await ledgerEntries(services), target);
  },
});
