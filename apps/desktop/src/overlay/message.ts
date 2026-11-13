import type { OverlayBlend } from '@suite/contracts';

// What main sends the review window's overlay page (review Phase 3 plan §3.2.2): the mock-up and how to show it, its
// offset as the page scrolls, and for Difference a capture of the site to blend with. The preload reads each again
// before using it, and sends nothing back.

export const OVERLAY_CHANNELS = {
  set: 'review-overlay:set',
  offset: 'review-overlay:offset',
  backdrop: 'review-overlay:backdrop',
} as const;

/** The furthest a mock-up is nudged, as OverlayFields allows. */
const OFFSET_MAX = 4_096;

export interface OverlayImage {
  src: string; // a PNG, JPEG or WebP data: URL
  opacity: number;
  x: number;
  y: number;
  blend: OverlayBlend;
  /** Hidden, the image keeps its place. */
  visible: boolean;
}

const BLENDS: readonly unknown[] = ['normal', 'difference'] satisfies OverlayBlend[];

const DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const BACKDROP_URL = /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;

const field = (payload: unknown, name: string): unknown =>
  typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const nudge = (value: unknown): value is number => finite(value) && Math.abs(value) <= OFFSET_MAX;

/** `set`'s payload, or null for anything that isn't one. */
export function readOverlayImage(payload: unknown): OverlayImage | null {
  const src = field(payload, 'src');
  const opacity = field(payload, 'opacity');
  const x = field(payload, 'x');
  const y = field(payload, 'y');
  const blend = field(payload, 'blend');
  const visible = field(payload, 'visible');
  if (typeof src !== 'string' || !DATA_URL.test(src)) return null;
  if (!finite(opacity) || opacity < 0.1 || opacity > 0.9 || !nudge(x) || !nudge(y)) return null;
  if (!BLENDS.includes(blend) || typeof visible !== 'boolean') return null;
  return { src, opacity, x, y, blend: blend as OverlayBlend, visible };
}

/** `backdrop`'s payload: the site view as a JPEG or PNG data URL, or null for anything else. */
export function readOverlayBackdrop(payload: unknown): string | null {
  const src = field(payload, 'src');
  return typeof src === 'string' && BACKDROP_URL.test(src) ? src : null;
}

/** `offset`'s payload: where the image's top left goes, the page's scroll taken off. */
export function readOverlayOffset(payload: unknown): { x: number; y: number } | null {
  const x = field(payload, 'x');
  const y = field(payload, 'y');
  return finite(x) && finite(y) ? { x, y } : null;
}
