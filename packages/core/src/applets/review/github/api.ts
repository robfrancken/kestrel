// Review Phase 3 plan §3.3.4 (choice 8): the GitHub client's interface is the one every code host implements.
export type * from '../hosting/api';
export type { HostingApi as GitHubApi } from '../hosting/api';
