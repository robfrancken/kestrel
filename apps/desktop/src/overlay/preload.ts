import { ipcRenderer } from 'electron';

import { OVERLAY_CHANNELS, readOverlayBackdrop, readOverlayImage, readOverlayOffset } from './message';

// The overlay page's preload (review Phase 3 plan §3.2.2): it receives the mock-up, its offset and the site's capture
// from main, checks them again, and draws them. Hidden, the image keeps its source and place. It exposes nothing to the page and sends nothing back, so main adds no IPC channel.

function image(id: 'overlay' | 'backdrop' = 'overlay'): HTMLImageElement | null {
  return document.getElementById(id) as HTMLImageElement | null;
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
  document.body.classList.toggle('difference', frame.blend === 'difference');
  document.body.classList.toggle('hidden', !frame.visible);
  // An old capture never shows when Difference comes back: main sends a fresh one at once.
  if (frame.blend !== 'difference') image('backdrop')?.removeAttribute('src');
});

ipcRenderer.on(OVERLAY_CHANNELS.offset, (_event, payload: unknown) => {
  const offset = readOverlayOffset(payload);
  if (offset) moveTo(offset.x, offset.y);
});

ipcRenderer.on(OVERLAY_CHANNELS.backdrop, (_event, payload: unknown) => {
  const src = readOverlayBackdrop(payload);
  const backdrop = image('backdrop');
  if (src && backdrop && document.body.classList.contains('difference')) backdrop.src = src;
});
