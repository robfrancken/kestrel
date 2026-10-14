// @suite/egress (suite principles §3.2): the one gate every outbound connection passes, its allow rules and its
// ledger. It imports only Node built-ins, @suite/contracts and @suite/brand: the core and the main process load it
// at start-up.

export { createEgressGate, type EgressGate, type EgressGateOptions } from './gate';
export { memoryLedgerSink, type LedgerRow, type LedgerSink, type LedgerUse } from './ledger';
export { isLoopback, listenLoopback, type LoopbackListener } from './loopback';
export { normalizeHost, ruleCovers, sourceKey, type AllowRule, type Target } from './rules';
