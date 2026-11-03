import type { SuiteError } from '@suite/contracts';

import type { Rng } from '../runtime/random';
import { CONNECTION_IDS } from './connections';

// Fixture sets, picked with ?scenario=<name> (spec 03 §13).

export const SCENARIO_NAMES = [
  'default',
  'empty',
  'huge',
  'slow',
  'errors',
  'projects',
  'code',
  'themes',
  'files',
  'sites',
  'sites-nodocker',
  'sites-nophp',
  'sites-shared',
  'review',
  'review-empty',
  'deploy',
  'bigPlan',
  'erDiagram',
  'ai',
  'externalDrivers',
  'cloudToolsMissing',
  'sync',
  'plugins',
] as const;
export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export interface Scenario {
  name: ScenarioName;
  /** Start with the fixture connections, groups, known hosts and saved queries. */
  fixtures: boolean;
  /** Add 10,000 tables and the 1,000,000-row big_events table to prod-eu. */
  huge: boolean;
  /** Start with Projects, their links and a saved Server (suite integration design §4.6). */
  projects: boolean;
  /** Start with the code applet's scratchpads (run-code design §7 "Mock core"); needs `projects`. */
  code: boolean;
  /**
   * Start with the deploy applet's fixtures (deploy applet design §2.1): a Server linked to shop's staging, releases and
   * history on both of shop's Servers, a stale lock on production and two local runs; needs `projects`.
   */
  deploy: boolean;
  /** Start with two custom themes, one of them with problems (theming design §5). */
  customThemes: boolean;
  /** Start with SQL files in /mock/project/queries (database 1.x §6.3). */
  files: boolean;
  /** Start with the sites applet's sites and its fuller runtime list (local sites design §12); needs `projects`. */
  sites: boolean;
  /** The container runtime sites' services find (local sites design §8); absent means a ready Docker. */
  sitesDocker?: 'ready' | 'notInstalled' | 'daemonDown';
  /** sites Phase 3 (plan §3.1): `none` finds no PHP at all, host or managed. */
  sitesPhp?: 'none';
  /** sites Phase 3 (plan §3.2, §3.4): .test names and HTTPS on, and shop shared through a Cloudflare quick tunnel. */
  sitesShared?: boolean;
  /** Start signed in to github.com as ana (review design §5.2). */
  accounts: boolean;
  /** Every EXPLAIN plan has 5,000 nodes, for the Plan sub-tab's virtualised tree (WP 5.9 plan §3.2). */
  bigPlan: boolean;
  /** Add schemas `app` (300 tables with every kind of key), `audit` and `scratch` to prod-eu's shop (WP 5.8). */
  erDiagram: boolean;
  /**
   * WPs 5.16 and 5.17 (plan §5.2): AI on, an Anthropic provider with a key and a local Ollama, local-sqlite opted in,
   * and prod-eu opted in before it was protected, so it needs confirming again.
   */
  ai: boolean;
  /**
   * WP 5.1 (plan §5.3): drivers.list adds csv (from the external driver csv-files 0.1.0, served by the SQLite mock)
   * and legacy-x, which speaks protocol 2.0, so it is listed unavailable and can't be connected.
   */
  externalDrivers?: boolean;
  /** WP 5.19 (plan §5.2): connections.cloud.tools finds no Session Manager plugin. */
  cloudToolsMissing?: boolean;
  /**
   * WP 5.2 (plan §5.4): a driver registry of five drivers, csv-files installed at 0.1.0 with 0.2.0 listed, evil installed
   * and revoked, and decline-me declined in the trust prompt.
   */
  plugins?: boolean;
  /**
   * WP 5.20 (plan §5.1): sync on to a folder with secrets encrypted and the passphrase set, one conflict, one
   * `endpointWithSecret` hold and one `runsCode` hold.
   */
  sync?: boolean;
  /** Delay before every method answers. */
  latency(rng: Rng): number;
  /** Delay between connection-state steps while opening. */
  stepMs: number;
  /** Connections that fail to open or test, by id. */
  connectFailures: Record<string, SuiteError>;
  /** When set, every query statement and table page fails with this error. */
  queryFailure: SuiteError | null;
}

const none = (): number => 0;

const ERRORS: Record<string, SuiteError> = {
  [CONNECTION_IDS.prodEu]: {
    code: 'SSH_AUTH_FAILED',
    message: 'All configured authentication methods failed for deploy@bastion.eu.example.com',
    hint: 'Check that your SSH agent holds the key for bastion-eu.',
    retryable: false,
  },
  [CONNECTION_IDS.stagingShop]: {
    code: 'CONNECTION_REFUSED',
    message: 'connect ECONNREFUSED staging-db.example.com:3306',
    retryable: true,
    data: { host: 'staging-db.example.com', port: 3306 },
  },
  [CONNECTION_IDS.devMaria]: {
    code: 'AUTH_FAILED',
    message: "Access denied for user 'root'@'localhost' (using password: YES)",
    engineCode: '1045',
    retryable: false,
  },
};

export const SCENARIOS: Record<ScenarioName, Scenario> = {
  default: {
    name: 'default',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  empty: {
    name: 'empty',
    fixtures: false,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  huge: {
    name: 'huge',
    fixtures: true,
    huge: true,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  slow: {
    name: 'slow',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: (rng) => 200 + Math.floor(rng() * 1800),
    stepMs: 600,
    connectFailures: {},
    queryFailure: null,
  },
  errors: {
    name: 'errors',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: ERRORS,
    queryFailure: {
      code: 'QUERY_ERROR',
      message: 'permission denied for table orders',
      engineCode: '42501',
      retryable: false,
    },
  },
  projects: {
    name: 'projects',
    fixtures: true,
    huge: false,
    projects: true,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  code: {
    name: 'code',
    fixtures: true,
    huge: false,
    projects: true,
    code: true,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  themes: {
    name: 'themes',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: true,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  files: {
    name: 'files',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: true,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  sites: {
    name: 'sites',
    fixtures: true,
    huge: false,
    projects: true,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: true,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  // Local sites design §8: the sites scenario on a machine without Docker or Podman.
  'sites-nodocker': {
    name: 'sites-nodocker',
    fixtures: true,
    huge: false,
    projects: true,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: true,
    sitesDocker: 'notInstalled',
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  // Local sites Phase 3 plan §3.1: the sites scenario on a machine with no PHP, managed or not, so the php rung offers
  // the manifest's PHP.
  'sites-nophp': {
    name: 'sites-nophp',
    fixtures: true,
    huge: false,
    projects: true,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: true,
    sitesPhp: 'none',
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  // Local sites Phase 3 plan §3.2 and §3.4: the sites scenario with .test names and HTTPS on, and shop shared.
  'sites-shared': {
    name: 'sites-shared',
    fixtures: true,
    huge: false,
    projects: true,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: true,
    sitesShared: true,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  // Review design §5.2: the shop Project, a signed-in account and the mock's GitHub; review-empty is signed out.
  review: {
    name: 'review',
    fixtures: true,
    huge: false,
    projects: true,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: true,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  'review-empty': {
    name: 'review-empty',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  deploy: {
    name: 'deploy',
    fixtures: true,
    huge: false,
    projects: true,
    code: false,
    deploy: true,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  bigPlan: {
    name: 'bigPlan',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: true,
    erDiagram: false,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  erDiagram: {
    name: 'erDiagram',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: true,
    ai: false,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  ai: {
    name: 'ai',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: true,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  externalDrivers: {
    name: 'externalDrivers',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    externalDrivers: true,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  cloudToolsMissing: {
    name: 'cloudToolsMissing',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    cloudToolsMissing: true,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  plugins: {
    name: 'plugins',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    plugins: true,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
  sync: {
    name: 'sync',
    fixtures: true,
    huge: false,
    projects: false,
    code: false,
    deploy: false,
    customThemes: false,
    files: false,
    sites: false,
    accounts: false,
    bigPlan: false,
    erDiagram: false,
    ai: false,
    sync: true,
    latency: none,
    stepMs: 20,
    connectFailures: {},
    queryFailure: null,
  },
};

/** The scenario named in a URL query string (`?scenario=huge`), or `default`. */
export function scenarioFromSearch(search: string): ScenarioName {
  const name = new URLSearchParams(search).get('scenario');
  return SCENARIO_NAMES.find((n) => n === name) ?? 'default';
}
