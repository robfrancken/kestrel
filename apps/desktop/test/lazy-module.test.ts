import { describe, expect, it } from 'vitest';

import { lazyExport, lazyModule } from '../src/shared/lazy-module';

// The core's npm modules for drivers it may never use (pg, pg-cursor, mysql2, ssh2) load on first use, not at
// start (PERF-2, #62): the build hands the bundle these stand-ins instead of a top-level require().

class Widget {
  static kind = 'widget';
  constructor(readonly size: number) {}
}

function counted<T>(value: T): { load: () => T; loads: () => number } {
  let loads = 0;
  return { load: () => (loads++, value), loads: () => loads };
}

describe('lazyModule', () => {
  it('loads nothing until a property is read, then loads once', () => {
    const module = counted({ createConnection: (n: number) => n * 2, Widget });
    const lazy = lazyModule(module.load);
    expect(module.loads()).toBe(0);
    expect(lazy.createConnection(21)).toBe(42);
    expect(new lazy.Widget(3).size).toBe(3);
    expect(module.loads()).toBe(1);
  });

  it('stands in for a module that is itself a class: new, statics, instanceof', () => {
    const module = counted(Widget);
    const LazyWidget = lazyModule(module.load);
    expect(module.loads()).toBe(0);
    const widget = new LazyWidget(5);
    expect(widget).toBeInstanceOf(Widget);
    expect(widget).toBeInstanceOf(LazyWidget);
    expect(widget.size).toBe(5);
    expect(LazyWidget.kind).toBe('widget');
    expect(module.loads()).toBe(1);
  });

  it('stands in for a module that is a plain function', () => {
    const lazy = lazyModule(() => (a: number, b: number) => a + b);
    expect(lazy(2, 3)).toBe(5);
  });

  it('answers `in` and key listing from the real module', () => {
    const lazy = lazyModule(() => ({ a: 1, b: 2 }));
    expect('a' in lazy).toBe(true);
    expect(Object.keys(lazy)).toEqual(['a', 'b']);
  });
});

describe('lazyExport', () => {
  it('stands in for one named export (a class) and loads on first use', () => {
    const module = counted({ Client: Widget });
    const Client = lazyExport<typeof Widget>(module.load, 'Client');
    expect(module.loads()).toBe(0);
    expect(new Client(7)).toBeInstanceOf(Widget);
    expect(module.loads()).toBe(1);
  });
});
