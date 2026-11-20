---
title: Keyboard shortcuts
---

<script setup>
import data from './.generated/commands.json';

// Generated from the app's command registry (scripts/export-commands.ts); never edit the table by hand.
// {brand} in the data is filled in at build time (brandData in .vitepress/brand-plugin.ts).
const MENUS = {
  'app.file': 'File menu',
  'app.edit': 'Edit menu',
  'app.view': 'View menu',
  'app.connection': 'Connection menu',
  'app.query': 'Query menu',
  'app.window': 'Window menu',
  'app.help': 'Help menu',
  objectContext: 'Right-click a table or other object',
  connectionContext: 'Right-click a connection',
  tabContext: 'Right-click a tab',
  gridContext: 'Right-click in the data grid',
  editorContext: 'Right-click in the SQL editor',
  tableToolbar: 'Table toolbar',
  resultToolbar: 'Result toolbar',
  welcomeActions: 'Welcome screen',
};

const groups = [];
for (const command of data.commands) {
  const name = command.category ?? 'Other';
  let group = groups.find((g) => g.name === name);
  if (!group) groups.push((group = { name, commands: [] }));
  group.commands.push(command);
}

const others = (keys) => (keys.win === keys.linux ? keys.win : `${keys.win ?? '—'} (Windows), ${keys.linux ?? '—'} (Linux)`);
// An applet's own menu (Scratchpad, Site…) has the Query menu's place; the data carries its title.
const where = (command) =>
  command.menus.map((m) => (m.menuTitle ? `${m.menuTitle} menu` : (MENUS[m.menu] ?? m.menu))).join(', ');
</script>

# Keyboard shortcuts

These are the default shortcuts. You can change any of them in **Settings → Keyboard shortcuts**, and every command is also in the command palette (<kbd>⌘K</kbd> on macOS, <kbd>Ctrl+K</kbd> on Windows and Linux).

This page is generated from {brand}'s own list of commands, so it always matches the app.

<template v-for="group in groups" :key="group.name">
  <h2 :id="group.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')">{{ group.name }}</h2>
  <table>
    <thead>
      <tr><th>Command</th><th>macOS</th><th>Windows and Linux</th><th>Also in</th></tr>
    </thead>
    <tbody>
      <tr v-for="command in group.commands" :key="command.id">
        <td>{{ command.title }}</td>
        <td><kbd v-if="command.keys.mac">{{ command.keys.mac }}</kbd><span v-else>—</span></td>
        <td><kbd v-if="command.keys.win || command.keys.linux">{{ others(command.keys) }}</kbd><span v-else>—</span></td>
        <td>{{ where(command) }}</td>
      </tr>
    </tbody>
  </table>
</template>
