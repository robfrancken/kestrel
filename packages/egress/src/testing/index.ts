// @suite/egress/testing: process-wide hooks for tests and test builds (the connection recorder), and a TLS chain check
// for the core's CA tests.
export * from './recorder';
export { verifyChain } from './tls';
