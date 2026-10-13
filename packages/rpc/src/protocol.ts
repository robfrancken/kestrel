import { isSuiteError, type SuiteError } from '@suite/contracts';

/** The messages on every RPC port (spec 02 §4.1). */
export type RpcMessage =
  | { t: 'hello'; contractVersion: string; role: 'client' | 'server'; windowId?: string }
  | { t: 'req'; id: number; method: string; params: unknown }
  | { t: 'res'; id: number; ok: true; result: unknown }
  | { t: 'res'; id: number; ok: false; error: SuiteError }
  | { t: 'cancel'; id: number }
  | { t: 'evt'; event: string; payload: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

/** The message, if `value` is a well-formed RpcMessage; otherwise null (foreign or corrupt messages are ignored). */
export function parseRpcMessage(value: unknown): RpcMessage | null {
  if (!isRecord(value)) return null;
  switch (value['t']) {
    case 'hello': {
      const { contractVersion, role, windowId } = value;
      if (typeof contractVersion !== 'string' || (role !== 'client' && role !== 'server')) return null;
      if (windowId !== undefined && typeof windowId !== 'string') return null;
      return windowId === undefined
        ? { t: 'hello', contractVersion, role }
        : { t: 'hello', contractVersion, role, windowId };
    }
    case 'req':
      return isId(value['id']) && typeof value['method'] === 'string'
        ? { t: 'req', id: value['id'], method: value['method'], params: value['params'] }
        : null;
    case 'res': {
      const id = value['id'];
      if (!isId(id)) return null;
      if (value['ok'] === true) return { t: 'res', id, ok: true, result: value['result'] };
      return value['ok'] === false && isSuiteError(value['error'])
        ? { t: 'res', id, ok: false, error: value['error'] }
        : null;
    }
    case 'cancel':
      return isId(value['id']) ? { t: 'cancel', id: value['id'] } : null;
    case 'evt':
      return typeof value['event'] === 'string'
        ? { t: 'evt', event: value['event'], payload: value['payload'] }
        : null;
    default:
      return null;
  }
}
