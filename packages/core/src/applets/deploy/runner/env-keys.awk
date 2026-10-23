# The `.env` parser of the key editor (deploy Phase 2 plan §3.6), run on the server with no input:
#   awk -v mode=keys -v marker=<marker> -v env=<.env> -f env-keys.awk
#   awk -v mode=values -v env=<.env> -f env-keys.awk
# It reads each assignment as phpdotenv does: an `export` prefix, spaces around `=`, a value in single quotes (literal)
# or double quotes (where \", \\ and \$ are escapes), a quoted value that goes on over the next lines up to its closing
# quote, and a value without quotes that ends at " #" (or is a comment when it starts with "#"). A key set twice keeps
# its first place and its last value, as phpdotenv loads it. Only names phpdotenv and the contract take are listed
# (A-Z a-z 0-9 _, 128 characters at most); the lines of other assignments are still read, so a value that goes on never
# looks like a key.
#   keys:   "\x1e<marker>\x1fkey\x1f<name>\x1f<1 when the value is empty, else 0>" per key. Names only: this is what
#           deploy.env.keys sends to the core.
#   values: "<name>\t<value>" per key, with \ written \\, a tab \t and a new line \n, so a line holds one key. For
#           sha256sum on the server only (stage.sh's snapshot, deploy.env.changedSince): never sent anywhere.
# Review of #291: the deploy's switch runs this while it holds the lock, so a hostile file can't stall it. Every loop is
# linear (lengths are read once, and no value is built up a character at a time), and a key whose value is over 64 KiB
# is left out. POSIX awk only: Ubuntu's mawk runs it.

# Where `quote` closes in `text`, from character `from` on, or 0. In double quotes a backslash escapes what follows.
function closing(text, quote, from,    i, c, len) {
  len = length(text)
  for (i = from; i <= len; i++) {
    c = substr(text, i, 1)
    if (quote == "\"" && c == "\\") i++
    else if (c == quote) return i
  }
  return 0
}

# Prints one line of a value for the values mode, as phpdotenv reads it (in double quotes, \" \\ and \$ stand for the
# character) and escaped for one line (\ as \\, a tab as \t), a character at a time.
function emit(text, quote,    i, c, next_c, len) {
  len = length(text)
  for (i = 1; i <= len; i++) {
    c = substr(text, i, 1)
    if (quote == "\"" && c == "\\" && i < len) {
      next_c = substr(text, i + 1, 1)
      if (next_c == "\"" || next_c == "\\" || next_c == "$") {
        c = next_c
        i++
      }
    }
    if (c == "\\") printf "\\\\"
    else if (c == "\t") printf "\\t"
    else printf "%s", c
  }
}

BEGIN {
  max = 65536
  n = 0
  while ((getline line < env) > 0) {
    sub(/\r$/, "", line)
    if (line !~ /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z0-9_.]*[ \t]*=/) continue
    key = line
    sub(/=.*/, "", key)
    sub(/^[ \t]*(export[ \t]+)?/, "", key)
    gsub(/[ \t]/, "", key)
    value = line
    sub(/^[^=]*=[ \t]*/, "", value)
    quote = substr(value, 1, 1)
    # The value's lines, as `got`, and their size: past `max`, the lines are only read to their closing quote.
    lines = 1
    if (quote == "\"" || quote == "\047") {
      value = substr(value, 2)
      end = closing(value, quote, 1)
      got[1] = end == 0 ? value : substr(value, 1, end - 1)
      size = length(got[1])
      while (end == 0 && (getline more < env) > 0) {
        sub(/\r$/, "", more)
        end = closing(more, quote, 1)
        size += length(more) + 1
        if (size <= max) got[++lines] = end == 0 ? more : substr(more, 1, end - 1)
      }
    } else {
      if (quote == "#") value = ""
      sub(/[ \t]+#.*$/, "", value)
      sub(/[ \t]+$/, "", value)
      got[1] = value
      size = length(value)
      quote = ""
    }
    if (size > max || key !~ /^[A-Za-z_][A-Za-z0-9_]*$/ || length(key) > 128) continue
    if (!(key in seen)) {
      seen[key] = 1
      order[++n] = key
    }
    count[key] = lines
    quotes[key] = quote
    for (i = 1; i <= lines; i++) parts[key, i] = got[i]
  }
  close(env)
  for (k = 1; k <= n; k++) {
    key = order[k]
    if (mode == "keys") {
      printf "\036%s\037key\037%s\037%d\n", marker, key, (count[key] == 1 && parts[key, 1] == "")
      continue
    }
    printf "%s\t", key
    for (i = 1; i <= count[key]; i++) {
      if (i > 1) printf "\\n"
      emit(parts[key, i], quotes[key])
    }
    printf "\n"
  }
}
