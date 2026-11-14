import { brand } from '@suite/brand';
import { suiteError, type NativeEntity, type NativeEntityKind, type RiskClass } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { listNative } from './native';
import { sitesError } from './store';

// A running S3 instance's buckets in the mock (brief 2026-11-14, B8; 2.76.0): where the core asks RustFS over loopback,
// the mock keeps them in memory, one bucket to start with. Create is `execute`; empty and remove are `destructive` with
// the name typed, and the mock's buckets hold no objects, so emptying changes nothing it shows.

interface EntityTarget {
  id: string;
  kind: NativeEntityKind;
  name: string;
}

const held = new WeakMap<MockState, Map<string, Map<string, NativeEntity>>>();

function bucketsOf(mock: MockState, id: string): Map<string, NativeEntity> {
  let byId = held.get(mock);
  if (!byId) {
    byId = new Map();
    held.set(mock, byId);
  }
  let buckets = byId.get(id);
  if (!buckets) {
    buckets = new Map([
      ['shop-uploads', { kind: 'bucket', name: 'shop-uploads', createdAt: '2026-11-01T09:00:00.000Z' }],
    ]);
    byId.set(id, buckets);
  }
  return buckets;
}

/** The instance's buckets, once it is an S3 service that runs. */
function runningBuckets(mock: MockState, id: string): Map<string, NativeEntity> {
  const service = listNative(mock).find((s) => s.id === id);
  if (!service) throw suiteError('NOT_FOUND', `No native service ${id}`);
  if (service.kind !== 's3') throw suiteError('UNSUPPORTED', `${id} holds no buckets`);
  if (service.state !== 'running')
    throw sitesError('INVALID_INPUT', `Start ${id} to see its buckets`, 'serviceNotRunning');
  return bucketsOf(mock, id);
}

const approve = (
  mock: MockState,
  riskClass: Extract<RiskClass, 'execute' | 'destructive'>,
  target: EntityTarget,
  summary: string,
  origin: OriginPort,
  signal: AbortSignal,
) =>
  requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass,
      target: `${target.id}/${target.name}`,
      context: { tag: 'local', name: brand.name },
      summary,
    },
    origin,
    signal,
  );

export const listEntities = (mock: MockState, id: string): NativeEntity[] =>
  [...runningBuckets(mock, id).values()].sort((a, b) => a.name.localeCompare(b.name));

export async function createEntity(
  mock: MockState,
  target: EntityTarget,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<NativeEntity> {
  const buckets = runningBuckets(mock, target.id);
  if (buckets.has(target.name))
    throw sitesError('INVALID_INPUT', `A bucket named ${target.name} exists`, 'entityExists');
  await approve(mock, 'execute', target, `Create the bucket ${target.name} in ${target.id}`, origin, signal);
  const bucket: NativeEntity = { kind: target.kind, name: target.name, createdAt: mock.iso() };
  buckets.set(target.name, bucket);
  return bucket;
}

/** Empties the bucket, or removes it with everything in it, once its name is typed and the box allows it. */
export async function dropEntity(
  mock: MockState,
  params: EntityTarget & { typed: string },
  remove: boolean,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const buckets = runningBuckets(mock, params.id);
  if (!buckets.has(params.name))
    throw sitesError('NOT_FOUND', `No bucket named ${params.name}`, 'entityNotFound');
  if (params.typed !== params.name) throw suiteError('INVALID_INPUT', `Type ${params.name} to go on`);
  const summary = remove
    ? `Delete the bucket ${params.name} in ${params.id}, with everything in it`
    : `Delete everything in the bucket ${params.name} in ${params.id}`;
  await approve(mock, 'destructive', params, summary, origin, signal);
  if (remove) buckets.delete(params.name);
}
