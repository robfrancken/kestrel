import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import { CommonResizablePanel, CommonResizablePanelGroup } from '.';

// UI hunt 4 (#5): the shell puts a side panel back to its saved width with the panel's own resize(), which reka exposes
// and the wrapper now passes on (the generator treats reka's useForwardExpose like defineExpose).
describe('CommonResizablePanel', () => {
  it('passes on what reka’s panel exposes: resize and getSize', () => {
    const panel = ref<{ resize?: unknown; getSize?: unknown } | null>(null);
    mount(
      defineComponent(
        () => () =>
          h(CommonResizablePanelGroup, { direction: 'horizontal' }, () => [
            h(
              CommonResizablePanel,
              { ref: panel, id: 'side', sizeUnit: 'px', defaultSize: 260 },
              () => 'side',
            ),
            h(CommonResizablePanel, { id: 'centre' }, () => 'centre'),
          ]),
      ),
    );
    expect(typeof panel.value?.resize).toBe('function');
    expect(typeof panel.value?.getSize).toBe('function');
  });
});
