/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import { familyId, GALLERY_DEMOS } from './demos';

const families = Object.keys(import.meta.glob('../common/*/index.ts'))
  .map((file) => /\/common\/([^/]+)\/index\.ts$/.exec(file)?.[1] ?? file)
  .sort((a, b) => a.localeCompare(b));

describe('gallery', () => {
  it('has a demo for every component family (WP 0.3 item 5)', () => {
    expect(GALLERY_DEMOS.map((demo) => demo.id)).toEqual(families);
  });

  it('derives family ids from demo file names', () => {
    expect(familyId('./demos/AlertDialogDemo.vue')).toBe('alert-dialog');
    expect(familyId('./demos/InputOtpDemo.vue')).toBe('input-otp');
  });
});
