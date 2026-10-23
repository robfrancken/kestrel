# The `.env` parser of the key editor (deploy Phase 2 plan §3.6), run on the server with no input:
#   awk -v mode=keys -v marker=<marker> -v env=<.env> -f env-keys.awk
#   awk -v mode=values -v env=<.env> -f env-keys.awk
# It reads each assignment as phpdotenv does: an `export` prefix, spaces around `=`, a value in single quotes (literal)
# or double quotes (where \" and \\ are escapes), a quoted value that goes on over the next lines up to its closing
# quote, and a value without quotes that ends at " #" (or is a comment when it starts with "#"). A key set twice keeps
# its first place and its last value, as phpdotenv loads it. Only names phpdotenv and the contract take are listed
# (A-Z a-z 0-9 _, 128 characters at most); the lines of other assignments are still read, so a value that goes on never
# looks like a key.
#   keys:   "\x1e<marker>\x1fkey\x1f<name>\x1f<1 when the value is empty, else 0>" per key. Names only: this is what
#           deploy.env.keys sends to the core.
#   values: "<name>\t<value>" per key, with \ written \\, a tab \t and a new line \n, so a line holds one key. For
#           sha256sum on the server only (stage.sh's snapshot, deploy.env.changedSince): never sent anywhere.
# POSIX awk only: Ubuntu's mawk runs it.

# Where `quote` closes in `text`, from character `from` on, or 0. In double quotes a backslash escapes what follows.
function closing(text, quote, from,    i, c) {
  for (i = from; i <= length(text); i++) {
    c = substr(text, i, 1)
    if (quote == "\"" && c == "\\") i++
    else if (c == quote) return i
  }
  return 0
}

# A double-quoted value as phpdotenv reads it: \" and \\ (and \$) stand for the character.
function unescape(text,    out, i, c, next_c) {
  out = ""
  for (i = 1; i <= length(text); i++) {
    c = substr(text, i, 1)
    next_c = substr(text, i + 1, 1)
    if (c == "\\" && (next_c == "\"" || next_c == "\\" || next_c == "$")) {
      out = out next_c
      i++
    } else out = out c
  }
  return out
}

function escaped(text,    out, i, c) {
  out = ""
  for (i = 1; i <= length(text); i++) {
    c = substr(text, i, 1)
    if (c == "\\") out = out "\\\\"
    else if (c == "\t") out = out "\\t"
    else if (c == "\n") out = out "\\n"
    else out = out c
  }
  return out
}

BEGIN {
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
    if (quote == "\"" || quote == "\047") {
      body = substr(value, 2)
      end = closing(body, quote, 1)
      while (end == 0 && (getline more < env) > 0) {
        sub(/\r$/, "", more)
        from = length(body) + 2
        body = body "\n" more
        end = closing(body, quote, from)
      }
      value = end == 0 ? body : substr(body, 1, end - 1)
      if (quote == "\"") value = unescape(value)
    } else if (substr(value, 1, 1) == "#") {
      value = ""
    } else {
      sub(/[ \t]+#.*$/, "", value)
      sub(/[ \t]+$/, "", value)
    }
    if (key !~ /^[A-Za-z_][A-Za-z0-9_]*$/ || length(key) > 128) continue
    if (!(key in seen)) {
      seen[key] = 1
      order[++n] = key
    }
    values[key] = value
  }
  close(env)
  for (i = 1; i <= n; i++) {
    key = order[i]
    if (mode == "keys") printf "\036%s\037key\037%s\037%d\n", marker, key, (values[key] == "")
    else printf "%s\t%s\n", key, escaped(values[key])
  }
}
