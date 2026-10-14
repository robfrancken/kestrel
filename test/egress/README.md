# The network test

`pnpm test:egress` (suite principles §3.3) checks that {brand} reaches no host its Network ledger doesn't list.

- `recorder.test.ts` tests the recorder itself (`@suite/egress/testing`).
- Then every `test/contract/*.contract.ts` file runs against the mock and the core with `setup.ts`, which installs the recorder: `net.Socket#connect`, `tls.connect` and `dns.lookup` are patched to record each TCP destination. When the file ends, any destination missing from the rows the process's gates recorded fails it. Loopback and Unix sockets are ignored.

The Electron side is covered by the e2e `e2e/specs/network.spec.ts`: a test build started with `SUITE_EGRESS_RECORD=<file>` records the main process's and the core's destinations into that file (loopback included under `SUITE_EGRESS_LOOPBACK=listed`), and the spec compares them with Settings → Network.
