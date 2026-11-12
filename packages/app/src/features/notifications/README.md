# notifications

Suite principles F4 (`docs/superpowers/specs/2026-10-14-suite-principles-shell-design.md` §7): notifications for
finished long jobs. A suite-wide feature: it belongs to no applet.

- **The sidebar line** (`components/NotificationsItem.vue`, UI-10, test id `shell.nav.notifications`): between Search
  and Settings on every screen, the word and the unread count (`notifications.bell.count`, none at zero); collapsed, a
  bell with a dot while something is unread (`notifications.bell.dot`). It opens, in a popover beside it
  (`notifications.popover`), the list (`components/NotificationsList.vue`) of the core's last 50, newest first. An entry with a link opens it as an
  in-app link (validated like any link, no confirmation sheet) and is marked read; **Mark all read** marks them all.
- **Live** (`composables/notifications.ts`): `notification.posted` adds to the list and, while this window has focus,
  shows a toast (with **Open** when there's a link). The list reloads when the window regains focus, because another
  window may have marked them read.
- **OS notifications** come from the main process (`apps/desktop/src/main/notifications.ts`), only while no window is
  focused and `notifications.os` is on; a click hands the link to the window as an `OpenRequest`, so the link sheet shows.
- **Commands:** `notifications.show`, `notifications.markAllRead`.

The core posts them (`runtimeInternals(services).notifications`); text is plain and never holds secrets.
