import { describe, expect, it } from 'vitest';

import {
  CENTER_MIN,
  fitSides,
  RIGHT_MIN,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  sideMax,
  type SidePanel,
} from '../side-fit';

// Hunt 5, F10: the side panels give way, the right one first, so the centre keeps CENTER_MIN.

const sidebar = (saved = 259, open = true): SidePanel => ({ open, saved, min: SIDEBAR_MIN });
const right = (saved = 320, open = true): SidePanel => ({ open, saved, min: RIGHT_MIN });

describe('fitSides', () => {
  it('keeps the saved widths while the centre has room', () => {
    expect(fitSides(1208, sidebar(), right())).toEqual({ sidebar: 259, right: 320 });
    expect(fitSides(259 + 320 + CENTER_MIN, sidebar(), right())).toEqual({ sidebar: 259, right: 320 });
  });

  it('narrows the right panel first, then the sidebar, each to its minimum', () => {
    expect(fitSides(259 + 320 + CENTER_MIN - 50, sidebar(), right())).toEqual({ sidebar: 259, right: 270 });
    expect(fitSides(259 + RIGHT_MIN + CENTER_MIN - 30, sidebar(), right())).toEqual({
      sidebar: 229,
      right: RIGHT_MIN,
    });
    expect(fitSides(400, sidebar(), right())).toEqual({ sidebar: SIDEBAR_MIN, right: RIGHT_MIN });
  });

  it('gives a closed panel nothing and takes nothing from it', () => {
    expect(fitSides(600, sidebar(0, false), right())).toEqual({ sidebar: 0, right: 600 - CENTER_MIN });
    expect(fitSides(520, sidebar(), right(320, false))).toEqual({ sidebar: 520 - CENTER_MIN, right: 0 });
  });

  it('stops each panel at its minimum, even where the centre then has less', () => {
    expect(fitSides(600, sidebar(190), right(210))).toEqual({ sidebar: SIDEBAR_MIN, right: RIGHT_MIN });
  });

  it('keeps the saved widths before the workspace is laid out', () => {
    expect(fitSides(0, sidebar(), right())).toEqual({ sidebar: 259, right: 320 });
  });
});

describe('sideMax', () => {
  it('stops a drag where the centre would get less than its minimum', () => {
    expect(sideMax(1036.6, 339, RIGHT_MIN)).toBe(1036 - 339 - CENTER_MIN);
    expect(sideMax(1400, 200, SIDEBAR_MIN, SIDEBAR_MAX)).toBe(SIDEBAR_MAX);
  });

  it("never goes under the panel's minimum", () => {
    expect(sideMax(600, 320, RIGHT_MIN)).toBe(RIGHT_MIN);
  });

  it("leaves the splitter's own limit before the workspace is laid out", () => {
    expect(sideMax(0, 320, RIGHT_MIN)).toBeUndefined();
    expect(sideMax(0, 320, SIDEBAR_MIN, SIDEBAR_MAX)).toBe(SIDEBAR_MAX);
  });
});
