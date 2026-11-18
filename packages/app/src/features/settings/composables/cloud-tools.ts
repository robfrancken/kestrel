import type { CloudTool, CloudToolStatus, SettingKey } from '@suite/contracts';

// Settings → Cloud tools (WP 5.19's path settings): which tool each setting points at, and what Detect says about it,
// from connections.cloud.tools. The core runs a path you set and never looks elsewhere; an empty one finds the tool for
// you (on PATH and in the usual install folders).

const TOOLS: Partial<Record<SettingKey, CloudTool>> = {
  'connections.awsCliPath': 'aws',
  'connections.ssmPluginPath': 'sessionManagerPlugin',
  'connections.kubectlPath': 'kubectl',
  'connections.azCliPath': 'az',
  'connections.cloudSqlProxyPath': 'cloudSqlProxy',
};

/** The cloud tool a path setting names, or null for any other setting. */
export const toolOfSetting = (key: SettingKey): CloudTool | null => TOOLS[key] ?? null;

/** Detect's sentence, as a locale key and its values. */
export function detection(status: CloudToolStatus): { key: string; params: Record<string, string> } {
  const path = status.path ?? '';
  const version = status.version ?? '';
  const found = status.configured ? 'uses' : 'found';
  switch (status.problem) {
    case 'missing':
      return status.configured && path !== ''
        ? { key: 'settings.toolPath.missingSet', params: { path } }
        : { key: 'settings.toolPath.missing', params: {} };
    case 'notApproved':
      return { key: 'settings.toolPath.notApproved', params: { path } };
    case 'outdated':
      return { key: 'settings.toolPath.outdated', params: { path, version } };
    default:
      return status.version === null
        ? { key: `settings.toolPath.${found}NoVersion`, params: { path } }
        : { key: `settings.toolPath.${found}`, params: { path, version } };
  }
}
