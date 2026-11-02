import { computed, watch, type ComputedRef } from 'vue';

import { useShell } from '#app/shell/use-shell';
import type { ValidationErrors } from '../composables/validation';
import type { SecretBag } from '../composables/secrets';
import { useConnectionDraftStore } from '../stores/draft';
import { sharesAws, signInKinds, toolsFor, tunnelAllowed, usesCloudSecret, withCloudFields } from './rules';
import { useCloudFormStore } from './store';
import { cloudErrors } from './validation';

// What ConnectionForm does for the cloud sections (WP 5.19 PR 7), whichever of them is on screen: it starts them with
// the saved connection's tunnel and sign-in, validates them, and keeps the draft consistent as other fields change.

export interface CloudForm {
  /** After the draft store has started: the saved tunnel and sign-in join the draft. */
  start(): void;
  errors: ComputedRef<ValidationErrors>;
  /** The cloud tools the chosen tunnel and sign-in run. */
  tools: ComputedRef<ReturnType<typeof toolsFor>>;
}

export function useCloudForm(bag: SecretBag): CloudForm {
  const store = useConnectionDraftStore();
  const cloud = useCloudFormStore();
  const ctx = useShell();
  /** The stored `cloudSecret` this form marked for deletion when nothing used it any more. */
  let clearedStored = false;
  const errors = computed(() => (store.draft ? cloudErrors(store.draft, cloud.accessKey) : {}));
  const tools = computed(() => (store.draft ? toolsFor(store.draft) : []));

  function start(): void {
    const draft = store.draft;
    if (!draft) return;
    withCloudFields(draft, store.original);
    clearedStored = false;
    cloud.start({
      tunnel: draft.tunnel?.kind === 'awsSsm' && draft.tunnel.accessKeyId !== null,
      auth: draft.auth?.kind === 'awsRdsIam' && draft.auth.accessKeyId !== null,
    });
    if (tools.value.length > 0) void cloud.needTools(ctx.core);
  }

  // Another engine: a tunnel needs a host, and each sign-in signs in to some engines only.
  watch(
    () => [store.draft?.engine, store.draft?.file, store.driver] as const,
    () => {
      const draft = store.draft;
      if (!draft) return;
      if (draft.tunnel && !tunnelAllowed(draft, store.driver)) draft.tunnel = null;
      const auth = draft.auth;
      if (auth && auth.kind !== 'gcpCloudSqlIam' && !signInKinds(draft.engine).includes(auth.kind))
        draft.auth = null;
    },
  );

  // An SSM tunnel and AWS IAM sign-in share one set of AWS credentials: the sign-in's follow the tunnel's.
  watch(
    () => {
      const draft = store.draft;
      if (!draft || !sharesAws(draft) || draft.tunnel?.kind !== 'awsSsm') return null;
      const { accessKeyId, profile, region } = draft.tunnel;
      return { accessKeyId, profile, region, key: cloud.accessKey.tunnel };
    },
    (shared) => {
      if (!shared || store.draft?.auth?.kind !== 'awsRdsIam') return;
      Object.assign(store.draft.auth, {
        accessKeyId: shared.accessKeyId,
        profile: shared.profile,
        region: shared.region,
      });
      cloud.accessKey.auth = shared.key;
    },
    { deep: true },
  );

  // Sign-in replaces the password: one typed before is dropped (a stored one is kept, unused, as for a pre-connect
  // command's password).
  watch(
    () => store.draft?.auth?.kind ?? null,
    (kind) => {
      if (kind !== null && bag.status.dbPassword !== undefined) bag.forget('dbPassword');
    },
  );

  // The connection's one cloud secret, once nothing uses it: a typed one is dropped and a stored one is deleted when
  // saving. Needed again before then, the stored one comes back.
  watch(
    () => (store.draft ? usesCloudSecret(store.draft, cloud.accessKey) : false),
    (uses) => {
      const status = bag.status.cloudSecret;
      if (uses) {
        if (clearedStored && status === 'cleared') bag.forget('cloudSecret');
        clearedStored = false;
      } else if (status === 'typed') bag.forget('cloudSecret');
      else if (status === undefined && store.isStored('cloudSecret')) {
        bag.clear('cloudSecret');
        clearedStored = true;
      }
    },
  );

  // The tools' status, once a tunnel or sign-in needs one (it may ask main to approve a configured path).
  watch(
    () => tools.value.length > 0,
    (needed) => {
      if (needed) void cloud.needTools(ctx.core);
    },
    { immediate: true },
  );

  return { start, errors, tools };
}
