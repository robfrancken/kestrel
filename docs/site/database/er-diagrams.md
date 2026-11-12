# ER diagrams

An ER diagram draws a schema's tables, their columns and the foreign keys between them, laid out for you. Use it to learn a database you don't know, or to see what a table is connected to.

## Open a diagram

- **The whole schema:** right-click a schema in the [object tree](./navigation.md#the-object-tree) and choose **Show diagram**. On MySQL, MariaDB and SQLite, which have no schemas, right-click the database.
- **One table and its neighbours:** right-click a table and choose **Show related tables**.
- **From the command palette:** **Show ER diagram** opens the schema you're in.

Each diagram opens in its own tab. It is read-only: nothing in it changes the database.

<DocsScreenshot name="er-diagram" alt="An ER diagram tab of prod-eu showing orders and the tables related to it by one foreign key, with orders selected and its columns, references and referencing tables on the side" caption="An ER diagram: the tables related to orders" light-only />

## Find your way

- **Tables**, on the side, lists every table. Type in **Find a table**, or press <kbd>⌘F</kbd> / <kbd>Ctrl+F</kbd>, to jump to one.
- Select a table to see its **Columns**, what it **References** and what is **Referenced by** it, with **Open data** and **Open structure**.
- **Related to** a table shows only the tables up to **Depth** keys away (1 to 3). **Back to whole schema** shows everything again.
- **Keys only** hides the columns that aren't part of a key.
- Drag a table to move it. The diagram remembers where you put it; **Re-layout** starts again, and you can undo that.

A diagram shows at most 500 tables at once. For a bigger schema, pick the tables to start from. When the schema changes, the diagram says so: reload it to see the change.

## Export and copy

**Export** saves the view or the whole diagram as an SVG or PNG image, or as Mermaid text to paste into a README. **Copy** puts it on the clipboard as an image or as Mermaid text.
