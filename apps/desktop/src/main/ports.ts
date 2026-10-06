import { CORE_PORT_CHANNEL, WINDOW_PORT_MESSAGE } from '../shared/handshake';

// Port wiring (spec 01 §2.4): one channel per `connectCore()` call. One end goes to the core with the window id,
// the other to the window's preload, which forwards it into the page.

/** The core process, typed structurally (Electron's UtilityProcess in the app, a fake in tests). */
export interface PortSink<Port> {
  postMessage(message: unknown, transfer?: Port[]): void;
}

/** A window's webContents, typed structurally. */
export interface PortTarget<Port> {
  postMessage(channel: string, message: unknown, transfer: Port[]): void;
}

export type ChannelFactory<Port> = () => { port1: Port; port2: Port };

export function connectWindowPort<Port>(
  core: PortSink<Port>,
  target: PortTarget<Port>,
  windowId: string | null,
  createChannel: ChannelFactory<Port>,
): void {
  const { port1, port2 } = createChannel();
  core.postMessage({ type: WINDOW_PORT_MESSAGE, windowId }, [port1]);
  target.postMessage(CORE_PORT_CHANNEL, null, [port2]);
}

/** A port for the main process's own calls to the core (no window); the caller owns the returned end. */
export function connectMainPort<Port>(core: PortSink<Port>, createChannel: ChannelFactory<Port>): Port {
  const { port1, port2 } = createChannel();
  core.postMessage({ type: WINDOW_PORT_MESSAGE, windowId: null }, [port1]);
  return port2;
}
