# The shared safe-read check's reads (servers/logs), after the library's own `say`: logs.sh's logs_check and
# monitor.sh's root_check run them. Whether the kernel protects hard links is read as the login; the check's `stat`
# argv runs after the runner that comes before it (root's, as the caller runs it), each line of it said as `stat`, the
# whole capped at CHECK_OUTPUT_MAX. The core judges what they say (parseCheck).
say_hardlinks() { say hardlinks "$(head -c 4 /proc/sys/fs/protected_hardlinks 2>/dev/null | tr -cd 0-9)"; }
say_stats() {
  local line
  say_hardlinks
  while IFS= read -r line; do say stat "$line"; done < <("$@" 2>/dev/null </dev/null | head -c 65536)
}
