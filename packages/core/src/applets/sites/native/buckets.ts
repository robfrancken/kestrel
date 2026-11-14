import {
  BUCKET_NAME_PATTERN,
  MAX_NATIVE_ENTITIES,
  suiteError,
  type NativeEntity,
  type NativeEntityKind,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import { LOOPBACK_PURPOSE } from '../ports';
import { sitesError } from '../view';
import type { LoopbackFetch } from './loopback';
import { createBucket, deleteBucket, emptyBucket, listBuckets, type S3Target } from './s3-api';
import { localS3KeysOf, type LocalS3Keys } from './s3-keys';
import { nativeApprover, nativeServiceOf, type NativeApproval } from './service';

// sites.native.entities.* (B8, 2.76.0; WP 13.25): a running S3 instance's buckets, through its own listener on
// 127.0.0.1 with this computer's pair (s3-api.ts). Listing reads; creating one asks the `execute` rung; emptying one,
// or removing it with everything in it, asks the `destructive` rung once its name is typed. A bucket that exists, or
// one that doesn't, is said before anything is asked.

export interface EntityTarget {
  id: string;
  kind: NativeEntityKind;
  name: string;
}

export interface NativeEntitiesDeps {
  /** The running S3 instance's port (NativeServices.s3Port). */
  s3Port(id: string): Promise<number>;
  keys(): Promise<LocalS3Keys>;
  fetch: LoopbackFetch;
  approve(request: NativeApproval, origin: OriginPort, signal: AbortSignal): Promise<void>;
  now?: () => Date;
}

export interface NativeEntities {
  list(id: string, signal: AbortSignal): Promise<NativeEntity[]>;
  create(target: EntityTarget, origin: OriginPort, signal: AbortSignal): Promise<NativeEntity>;
  /** Empties the bucket, and with `remove` deletes it too. */
  drop(
    target: EntityTarget & { typed: string },
    remove: boolean,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<void>;
}

/** What a listed bucket's creation date may be: ISO, as S3 writes it. */
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]{8,15}Z$/;

export function nativeEntities(deps: NativeEntitiesDeps): NativeEntities {
  async function targetOf(id: string): Promise<S3Target> {
    const port = await deps.s3Port(id);
    return { port, keys: await deps.keys(), fetch: deps.fetch, ...(deps.now ? { now: deps.now } : {}) };
  }

  async function bucketsOf(target: S3Target, signal: AbortSignal): Promise<NativeEntity[]> {
    return (await listBuckets(target, signal))
      .filter((bucket) => BUCKET_NAME_PATTERN.test(bucket.name))
      .map((bucket) => ({
        kind: 'bucket' as const,
        name: bucket.name,
        createdAt: bucket.createdAt !== null && ISO.test(bucket.createdAt) ? bucket.createdAt : null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, MAX_NATIVE_ENTITIES);
  }

  return {
    async list(id, signal) {
      return bucketsOf(await targetOf(id), signal);
    },

    async create({ id, name }, origin, signal) {
      const target = await targetOf(id);
      if ((await bucketsOf(target, signal)).some((bucket) => bucket.name === name))
        throw sitesError('INVALID_INPUT', `A bucket named ${name} exists`, 'entityExists');
      await deps.approve(
        { riskClass: 'execute', target: `${id}/${name}`, summary: `Create the bucket ${name} in ${id}` },
        origin,
        signal,
      );
      await createBucket(target, name, signal);
      const made = (await bucketsOf(target, signal)).find((bucket) => bucket.name === name);
      return made ?? { kind: 'bucket', name, createdAt: null };
    },

    async drop({ id, name, typed }, remove, origin, signal) {
      const target = await targetOf(id);
      if (!(await bucketsOf(target, signal)).some((bucket) => bucket.name === name))
        throw sitesError('NOT_FOUND', `No bucket named ${name}`, 'entityNotFound');
      if (typed !== name) throw suiteError('INVALID_INPUT', `Type ${name} to go on`);
      await deps.approve(
        {
          riskClass: 'destructive',
          target: `${id}/${name}`,
          summary: remove
            ? `Delete the bucket ${name} in ${id}, with everything in it`
            : `Delete everything in the bucket ${name} in ${id}`,
        },
        origin,
        signal,
      );
      await emptyBucket(target, name, signal);
      if (remove) await deleteBucket(target, name, signal);
    },
  };
}

const cores = new WeakMap<CoreServices, NativeEntities>();

/** The core's bucket operations, over the egress gate's loopback fetch. */
export function nativeEntitiesOf(core: CoreServices): NativeEntities {
  const existing = cores.get(core);
  if (existing) return existing;
  const gate = runtimeInternals(core).egress;
  const natives = nativeServiceOf(core);
  const entities = nativeEntities({
    s3Port: (id) => natives.s3Port(id),
    keys: () => localS3KeysOf(core).ensure(),
    fetch: (url, init) => gate.fetch(url, init, LOOPBACK_PURPOSE),
    approve: nativeApprover(core),
  });
  cores.set(core, entities);
  return entities;
}
