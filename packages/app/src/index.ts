// @suite/app: the renderer (spec 01 §2.3). The desktop renderer and the browser dev entry call mountApp().
// First, before any module builds a zod schema.
import './zod-config';

export { mountApp } from './shell/mount';
export type { MountedApp, MountOptions } from './shell/mount';
export type { CoreConnector } from './services/core';
export { defineApplet, defineFeature } from './shell/types';
export type * from './shell/types';
export { useCore, useShell } from './shell/use-shell';
export { createResultRowSource } from './shared/grid/result-row-source';
export type { ResultRowSource } from './shared/grid/result-row-source';
