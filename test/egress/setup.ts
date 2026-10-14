import { installRecorder, missingFromLedger, recordedLedger } from '@suite/egress/testing';
import { afterAll, expect } from 'vitest';

// Runs before each contract file (vitest.config.ts): records every TCP destination the file's tests reach, and fails
// the file when one is missing from the ledger the gates recorded (suite principles §3.3).

const recorder = installRecorder();

afterAll(() => {
  const missing = missingFromLedger(recorder.destinations(), recordedLedger());
  recorder.uninstall();
  expect(missing, 'destinations reached without the egress gate listing them').toEqual([]);
});
