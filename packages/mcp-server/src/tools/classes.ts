import type { McpTool } from '@suite/contracts';

/**
 * What a tool reads, what it hands the model that someone else may have written, and what it changes (plan §3.4.2,
 * the lethal trifecta). What an agent reads is sent to its AI provider; that is the agent's leg, which {brand} can't
 * see. {brand}'s own leg is `sends`: no tool sends data anywhere, and results go only to the agent.
 */
export interface ToolClass {
  /** The user's data the result can hold. */
  privateData: string;
  /** Text in the result that people other than the user may have written. */
  untrusted: string;
  /** `no`, or `local`: changes data, on local, development and testing environments only. */
  changes: 'no' | 'local';
  /** The literal false: a tool that sent data to a host, a person, a file or a hand-off could not compile. */
  sends: false;
}

/** One entry per tool in the contract, whether or not this server lists it yet. */
export const MCP_TOOL_CLASSES: { readonly [T in McpTool]: ToolClass } = {
  list_connections: {
    privateData: 'connection names, engines and environments; no hosts, users or ports',
    untrusted: "connection names (the user's own)",
    changes: 'no',
    sends: false,
  },
  list_schemas: {
    privateData: 'database structure',
    untrusted: "schema and table names (a third-party database's are anyone's)",
    changes: 'no',
    sends: false,
  },
  describe_table: {
    privateData: 'database structure',
    untrusted: 'names, comments, defaults and checks',
    changes: 'no',
    sends: false,
  },
  run_query: {
    privateData: 'rows',
    untrusted: 'rows',
    changes: 'no',
    sends: false,
  },
  explain_query: {
    privateData: "the plan, with the query's literals",
    untrusted: 'relation names',
    changes: 'no',
    sends: false,
  },
  run_write: {
    privateData: 'the number of rows changed',
    untrusted: "the engine's error text",
    changes: 'local',
    sends: false,
  },
  list_findings: {
    privateData: 'findings',
    untrusted: "the tester's title, checklist text from the pull request",
    changes: 'no',
    sends: false,
  },
  get_finding: {
    privateData: 'captured requests, diff rows and a screenshot',
    untrusted: 'titles, descriptions, bodies, SQL, logs, mail and pixels',
    changes: 'no',
    sends: false,
  },
  list_requests: {
    privateData: 'captured request records',
    untrusted: 'paths and status lines',
    changes: 'no',
    sends: false,
  },
  get_request: {
    privateData: 'a captured request',
    untrusted: 'bodies, SQL and bindings, logs, exceptions and mail',
    changes: 'no',
    sends: false,
  },
  list_deploys: {
    privateData: 'deploy records',
    untrusted: 'commit subjects, branch and release names',
    changes: 'no',
    sends: false,
  },
  monitor_list_servers: {
    privateData:
      'watched servers: names, state, OS, kernel, latest usage and counts; no hosts, logins or addresses',
    untrusted: "server names (the user's own) and the OS and kernel names the server reports",
    changes: 'no',
    sends: false,
  },
  monitor_list_alerts: {
    privateData: 'alerts',
    untrusted: 'unit, mount, site and package names from the server, in titles and bodies',
    changes: 'no',
    sends: false,
  },
  monitor_list_error_groups: {
    privateData: 'error groups from server logs, redacted',
    untrusted: 'titles and culprits: log text, which anyone who reaches the server can write',
    changes: 'no',
    sends: false,
  },
  monitor_search_logs: {
    privateData: 'server log lines, redacted',
    untrusted: 'log lines, which anyone who reaches the server can write',
    changes: 'no',
    sends: false,
  },
  // 2.84.0: the result is the proposal's id alone. Nothing is saved or connected until the user reviews it and saves.
  propose_connection: {
    privateData: "none: only the proposal's id",
    untrusted: 'none',
    changes: 'no',
    sends: false,
  },
};
