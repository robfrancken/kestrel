# Errors

The **Errors** tab groups error lines, so the same exception a thousand times is one row with a count.

## Groups

Each row shows the error's title, where it comes from (the source, and the file and function in your app), how many times it happened, when it was last and first seen, and the last 24 hours as a small chart. Sort by **Last seen**, **Count** or **First seen**.

{applet.monitor} groups lines by what makes them the same error, not by their details. An exception is grouped by its class, its message with ids and values taken out, and the first frame in your app, so the same error on another order is the same group, and an edit above it in the file doesn't split it. nginx errors are grouped without the client and the request; 5xx responses by method, path and status.

## Open, resolved and ignored

Each group is **Open**, **Resolved** or **Ignored**:

- **Resolve** a group you fixed. If it happens again, it's open again and marked **Regressed**.
- **Ignore** a group you don't want to hear about. It still counts, but never alerts.

A group's page shows its hourly counts, the release it was seen in, and one stored example with its stack trace. Each group keeps its own example, so it outlives the stored lines. Groups are kept for 90 days after they were last seen.
