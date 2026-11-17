import { expect, type Page } from '@playwright/test';

import { openApp, runFromPalette, test, type MockApp } from './_harness';
import { openConnection, PROD_EU } from './a11y/screens';

// WP 5.8 in a real browser on the mock core's erDiagram scenario (ERD-2, ERD-3, ERD-5): open schema app's diagram from
// the explorer, see the composite key, move a table and find it there when the tab opens again, show related tables
// at depth 2, export SVG and copy Mermaid, and a 10,000-table schema's picker. The layout runs in the module worker here. Light and dark
// screenshots in test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/** Right-clicks a schema node in the explorer and runs Show diagram, waiting for the laid-out diagram. */
async function showDiagram(page: Page, schema: string): Promise<void> {
  await page.getByTestId(`explorer.node.schema.${schema}`).click({ button: 'right' });
  await page.getByTestId('explorer.menu.item.erDiagram.open').click();
  await expect(page.getByTestId('erDiagram.root')).toBeVisible();
}

async function find(page: Page, name: string): Promise<void> {
  const search = page.getByTestId('erDiagram.list.search');
  await search.fill(name);
  await expect(page.getByTestId(`erDiagram.list.item.${name}`)).toBeVisible();
  await search.press('Enter');
  await expect(page.getByTestId('erDiagram.details.name')).toHaveText(name);
}

test('schema app: the composite key, a moved table kept, related tables, light and dark', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'erDiagram', errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'prod-eu', PROD_EU);
  await showDiagram(page, 'app');
  await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');
  const canvas = page.getByTestId('erDiagram.canvas');
  await expect(canvas).toHaveAttribute('data-layout-runner', 'worker');

  // The composite key: one edge, and both columns in the details.
  await find(page, 'sales_shipment_lines');
  await expect(
    page.getByTestId('erDiagram.edge.sales_shipment_lines.sales_shipment_lines_line_fk'),
  ).toHaveCount(1);
  await expect(page.getByTestId('erDiagram.details.relation.sales_shipment_lines_line_fk')).toContainText(
    'sales_order_lines (order_id, line_no)',
  );
  await page.screenshot({ path: testInfo.outputPath('er-diagram-light.png') });

  // Move tree_nodes from the keyboard, close the tab, open it again: it is where it was left.
  await find(page, 'tree_nodes');
  const tree = page.getByTestId('erDiagram.node.tree_nodes');
  const before = await tree.getAttribute('transform');
  await canvas.press('Shift+ArrowRight');
  await canvas.press('Shift+ArrowRight');
  await expect(tree).not.toHaveAttribute('transform', before ?? '');
  const moved = await tree.getAttribute('transform');
  // Closing the tab saves a move it hadn't saved yet.
  await runFromPalette(page, 'Close tab');
  await expect(page.getByTestId('erDiagram.root')).toHaveCount(0);
  await showDiagram(page, 'app');
  await find(page, 'tree_nodes');
  await expect(page.getByTestId('erDiagram.node.tree_nodes')).toHaveAttribute('transform', moved ?? '');

  // Related tables of sales_orders, then two keys away.
  await find(page, 'sales_orders');
  await page.getByTestId('erDiagram.details.related').click();
  await expect(page.getByTestId('erDiagram.toolbar.breadcrumb')).toContainText('Related to sales_orders');
  await expect(page.getByTestId('erDiagram.node.acct_users')).toBeVisible();
  await expect(page.getByTestId('erDiagram.node.sales_shipment_lines')).toHaveCount(0);
  await page.getByTestId('erDiagram.toolbar.depth').selectOption('2');
  await expect(page.getByTestId('erDiagram.node.sales_shipment_lines')).toBeVisible();

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('er-diagram-dark.png') });
  expect(errors).toEqual([]);
});

test('the zoom controls sit inside the canvas, under the minimap toggle; a small canvas starts without the minimap', async ({
  page,
}) => {
  const inside = async (): Promise<void> => {
    const canvas = await page.getByTestId('erDiagram.canvas').boundingBox();
    const controls = await page.getByTestId('erDiagram.controls').boundingBox();
    const toggle = await page.getByTestId('erDiagram.minimap.toggle').boundingBox();
    expect(controls?.x).toBeGreaterThanOrEqual(canvas?.x ?? 0);
    expect((controls?.x ?? 0) + (controls?.width ?? 0)).toBeLessThanOrEqual(
      (canvas?.x ?? 0) + (canvas?.width ?? 0),
    );
    expect((controls?.y ?? 0) + (controls?.height ?? 0)).toBeLessThanOrEqual(
      (canvas?.y ?? 0) + (canvas?.height ?? 0),
    );
    expect((toggle?.y ?? 0) + (toggle?.height ?? 0)).toBeLessThanOrEqual(controls?.y ?? 0);
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app, { scenario: 'erDiagram' });
  await openConnection(page, 'prod-eu', PROD_EU);
  await showDiagram(page, 'app');
  await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');
  await expect(page.getByTestId('erDiagram.minimap')).toBeVisible();
  await inside();
  await page.setViewportSize({ width: 800, height: 500 });
  await expect(page.getByTestId('erDiagram.minimap')).toHaveCount(0);
  await inside();
  await page.getByTestId('erDiagram.minimap.toggle').click();
  await expect(page.getByTestId('erDiagram.minimap')).toBeVisible();
});

test('exports the whole diagram as SVG through the browser prompt, and copies it as Mermaid', async ({
  page,
}) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'erDiagram', errors });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openConnection(page, 'prod-eu', PROD_EU);
  await showDiagram(page, 'app');
  await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');

  // A browser has no save dialog, so a prompt asks for the path; the mock core keeps the file.
  await page.getByTestId('erDiagram.toolbar.more').click();
  await page.getByTestId('erDiagram.export.svgWhole').click();
  const input = page.getByTestId('shell.dialog.input');
  await expect(input).toBeVisible();
  await input.fill('/home/me/app-diagram.svg');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByText('Exported the diagram to /home/me/app-diagram.svg')).toBeVisible();

  await page.getByTestId('erDiagram.toolbar.more').click();
  await page.getByTestId('erDiagram.copy.mermaid').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^erDiagram\n/);
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('sales_order_lines ||--o{ sales_shipment_lines : sales_shipment_lines_line_fk');
  // The hostile table's name is cut down to the grammar's safe characters.
  expect(text).toContain('    __text__script_x__script_ {');
  expect(text).not.toMatch(/<script|%%/);
  expect(errors).toEqual([]);
});

test('a 10,000-table schema opens on the picker, and one table shows its related tables', async ({
  page,
}) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'huge', errors });
  await openConnection(page, 'prod-eu', PROD_EU);
  await showDiagram(page, 'bulk');
  await expect(page.getByTestId('erDiagram.picker')).toContainText('10,000');
  await page.getByTestId('erDiagram.picker.search').fill('table_00042');
  await page.getByTestId('erDiagram.picker.item.table_00042').click();
  await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');
  await expect(page.getByTestId('erDiagram.node.table_00042')).toBeVisible();
  expect(errors).toEqual([]);
});
