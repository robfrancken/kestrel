// @suite/egress (suite principles §3.2): the one gate every outbound connection passes, its allow rules and its
// ledger, plus the loopback `*.localhost` router (sites design §7.2), its HTTPS listener and the `.test` DNS responder
// (sites Phase 3 plan §3.2), and the router's share listeners (plan §3.4). It imports only Node built-ins, @suite/contracts and @suite/brand: the core and the main
// process load it at start-up. The review window's proxy (review Phase 3 plan §3.1.4) runs in the core. The MCP
// bridge's local socket or named pipe (WP 5.18) is here too, since it needs `net`, and so is the untrusted-data
// envelope that MCP results and the AI context (WP 5.16) wrap what they send a model in, at `@suite/egress/untrusted`.

export { isLoopbackHost, originKey, originRefuser } from './browse/address';
export {
  originKeys,
  startBrowseProxy,
  type BrowseProxy,
  type BrowseProxyOptions,
  type BrowseWindow,
} from './browse/proxy';
export { listenLoopbackDns, type DnsListener } from './dns/responder';
export { createEgressGate, type EgressGate, type EgressGateOptions } from './gate';
export type { FetchOptions } from './fetch';
export { memoryLedgerSink, type LedgerRow, type LedgerSink, type LedgerUse } from './ledger';
export { isLoopback, listenLoopback, type LoopbackListener } from './loopback';
export {
  bridgeProof,
  connectLocalSocket,
  isLocalSocketEndpoint,
  listenLocalSocket,
  type LocalSocketListener,
} from './local-socket';
export { normalizeHost, ruleCovers, sourceKey, type AllowRule, type Target } from './rules';
export {
  startLoopbackRouter,
  type LocalUiEvent,
  type LocalUiRoute,
  type LoopbackRouter,
  type ShareEvent,
  type ShareRoute,
} from './router/client';
export {
  listenLoopbackHttp,
  listenLoopbackHttps,
  secureContexts,
  type PageText,
  type RouterCert,
  type RouterHooks,
  type RouterListener,
  type RouterPages,
  type RouterRoute,
  type SecureLookup,
} from './router/proxy';
export {
  recordBytes,
  type CaptureBatch,
  type CaptureSite,
  type RecordedBody,
  type RouterRecord,
} from './router/capture';
export { resolvesToLoopback } from './router/resolve';
export { isPrivateAddress } from './share/address';
