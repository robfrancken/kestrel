<script lang="ts">
import type { CellValue } from '@suite/contracts';
import { h, type FunctionalComponent, type PropType } from 'vue';

import type { GridColumn } from '../types';
import { formatCell } from './format';

// One cell's content (WP 1.9 item 2). A functional component: no instance, computed or watcher per cell
// (03 §12), so a fast scroll that replaces every visible cell each frame stays cheap. Its styles live with the
// grid's (`.grid-value` in DataGrid.vue).

export interface CellViewProps {
  value: CellValue | undefined;
  column: GridColumn;
  nullText?: string;
}

const CellView: FunctionalComponent<CellViewProps> = (props) => {
  const cell = formatCell(props.value, props.column, { nullText: props.nullText ?? 'NULL' });
  return h(
    'span',
    { 'data-cell': '', class: ['grid-value', cell.className, `align-${cell.align}`] },
    cell.text,
  );
};

CellView.props = {
  // String comes before Boolean: with Boolean first, Vue casts an empty string to `true`, and the empty string
  // would render as a boolean instead of an empty cell.
  value: {
    type: [String, Number, Boolean, Object, null] as PropType<CellValue | undefined>,
    default: undefined,
  },
  column: { type: Object as PropType<GridColumn>, required: true },
  nullText: { type: String, default: 'NULL' },
};

export default CellView;
</script>
