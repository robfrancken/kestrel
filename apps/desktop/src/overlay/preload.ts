import { ipcRenderer } from 'electron';

import { OVERLAY_CHANNELS, readOverlayImage, readOverlayOffset } from './message';

// The overlay page's preload (review Phase 3 plan §3.2.2): it receives the mock-up and its offset from main, checks
// them again, and draws them. It exposes nothing to the page and sends nothing back, so main adds no IPC channel.

function image(): HTMLImageElement | null {
  return document.getElementById('overlay') as HTMLImageElement | null;
}

function moveTo(x: number, y: number): void {
  const img = image();
  if (img) img.style.transform = `translate(${x}px, ${y}px)`;
}

ipcRenderer.on(OVERLAY_CHANNELS.set, (_event, payload: unknown) => {
  const frame = readOverlayImage(payload);
  const img = image();
  if (!frame || !img) return;
  img.src = frame.src;
  img.style.opacity = String(frame.opacity);
  moveTo(frame.x, frame.y);
});

ipcRenderer.on(OVERLAY_CHANNELS.offset, (_event, payload: unknown) => {
  const offset = readOverlayOffset(payload);
  if (offset) moveTo(offset.x, offset.y);
});
