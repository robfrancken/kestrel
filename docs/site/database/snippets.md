# Snippets

A snippet is a piece of SQL you use often, kept with a short prefix. Type the prefix in a query tab and pick it from the completion list to insert it, then <kbd>Tab</kbd> through the places to fill in.

## Open the snippets

Choose **Show snippets** in the **View** menu or the command palette. The **Snippets** panel opens on the right, with the snippets for **This connection** first, then those for **All connections**. Search to find one.

<DocsScreenshot name="snippets" alt="A query tab on local.sqlite with the Snippets panel on the right: Recent orders under This connection, and Select all, Count rows and Update by id under All connections" caption="The Snippets panel" light-only />

## Add a snippet

Choose **New snippet…** in the panel or the command palette, then fill in:

- **Name** and **Prefix**, the text you type to insert it.
- **Available on**: **All connections**, or only this one.
- **Description**, shown in the completion list.
- **Body**: the SQL. Mark the places to fill in as tab stops, `${1:placeholder}` or `${name}`. For a literal `${name}`, such as a [query parameter](./query-parameters.md), write the braces as `\{` and `\}`: `$\{name\}`.

Press <kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd> to save it.

## Use and share snippets

Each snippet in the panel can be inserted (**Insert snippet into the query**), edited (**Edit snippet**, <kbd>F2</kbd>) or deleted (**Delete snippet**). Nothing runs when you insert one: it only adds text.

**Export snippets…** saves them to a JSON file, and **Import snippets…** reads one, so a team can share them. Your snippets are part of your settings, so [sync](../guide/sync.md) carries them to your other computers.
