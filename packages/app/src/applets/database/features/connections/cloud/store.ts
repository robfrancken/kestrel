import { toSuiteError, type CloudToolStatus, type SuiteError } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';

import type { AwsOwner } from './rules';
import { cloudFieldErrors } from './validation';

// What the connection form's cloud sections share for one open form (WP 5.19 PR 7): the cloud tools' status and the
// AWS profiles (each asked for once, when first needed), whether each AWS credential uses an access key instead of a
// profile, and the cloud fields the core last refused. Never a secret: `cloudSecret` lives in the form's secret bag.

export const useCloudFormStore = defineStore('connections.cloud', () => {
  const tools = shallowRef<CloudToolStatus[] | null>(null);
  const toolsError = shallowRef<SuiteError | null>(null);
  const checkingTools = shallowRef(false);
  const profiles = shallowRef<string[]>([]);
  let profilesAsked = false;
  /** "Use an access key instead", per credential: on, the key id and `cloudSecret` replace the profile. */
  const accessKey = ref<Record<AwsOwner, boolean>>({ tunnel: false, auth: false });
  /** Each cloud field the core refused last, by its draft path (`tunnel.target`), as a locale key. */
  const refused = ref<Record<string, string>>({});

  /** Asks the core for each cloud tool's status; `connections.cloud.tools` may ask main to approve a configured path. */
  async function checkTools(core: CoreClient): Promise<void> {
    if (checkingTools.value) return;
    checkingTools.value = true;
    toolsError.value = null;
    try {
      tools.value = (await core.connections.cloud.tools()).tools;
    } catch (error) {
      toolsError.value = toSuiteError(error);
    } finally {
      checkingTools.value = false;
    }
  }

  /** The tools' status, asked for once per form. */
  async function needTools(core: CoreClient): Promise<void> {
    if (tools.value === null && toolsError.value === null) await checkTools(core);
  }

  /** The AWS CLI's profiles for the profile fields' suggestions, asked for once per form; none on a failure. */
  async function needProfiles(core: CoreClient): Promise<void> {
    if (profilesAsked) return;
    profilesAsked = true;
    try {
      profiles.value = (await core.connections.cloud.awsProfiles()).profiles;
    } catch {
      profiles.value = [];
    }
  }

  /**
   * Marks the cloud fields an INVALID_INPUT names (`cloudField`, or a cloud conflict), with `prefix` before a picker's
   * parameter names. Returns whether the error named any; one that names none leaves the marks as they are.
   */
  function refuse(error: unknown, prefix = ''): boolean {
    const marked = cloudFieldErrors(toSuiteError(error), prefix);
    if (Object.keys(marked).length === 0) return false;
    refused.value = { ...refused.value, ...marked };
    return true;
  }

  /** Forgets the core's marks on fields: they show until the field changes, or until the next save or test. */
  function forget(field?: string): void {
    if (field === undefined) refused.value = {};
    else if (field in refused.value)
      refused.value = Object.fromEntries(Object.entries(refused.value).filter(([key]) => key !== field));
  }

  /** Starts over for a form that opens: the access-key choices follow the draft's saved credentials. */
  function start(keys: Record<AwsOwner, boolean>): void {
    tools.value = null;
    toolsError.value = null;
    profiles.value = [];
    profilesAsked = false;
    accessKey.value = { ...keys };
    refused.value = {};
  }

  return {
    tools,
    toolsError,
    checkingTools,
    profiles,
    accessKey,
    refused,
    checkTools,
    needTools,
    needProfiles,
    refuse,
    forget,
    start,
  };
});
