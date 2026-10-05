import '@suite/ui-kit/styles.css';

import { createApp, h, ref } from 'vue';

import { SqlEditor } from '../src/index';

// Task 7 replaces this with the full demo page.
const value = ref('SELECT 1;');
createApp({
  render: () =>
    h(SqlEditor, {
      modelValue: value.value,
      'onUpdate:modelValue': (next: string) => (value.value = next),
      dialect: 'postgres',
      settings: {
        fontFamily: '',
        fontSize: 13,
        tabSize: 2,
        lineNumbers: true,
        wordWrap: false,
        autocomplete: true,
      },
    }),
}).mount('#app');
