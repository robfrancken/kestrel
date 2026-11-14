# The deploy output mask (deploy applet design §3.4, DEPLOY-14), run on the server: awk -v env=<.env> -f mask.awk.
# It reads the .env file first and keeps the values of keys ending in PASSWORD, SECRET, KEY, TOKEN, PASS, DSN or AUTH,
# the password inside a URL in a key ending in URL (DB_URL, REDIS_URL), and each line of a quoted value that spans
# lines; only values of 6 characters or more. Then it copies its input, line by line, with each value replaced by
# ****, longest first, so a value that contains another is masked whole. Values are matched as plain text (index),
# never as patterns. POSIX awk only: Ubuntu's mawk runs it.

function keep(value) {
  if (length(value) >= 6) secrets[++n] = value
}

# The password of a URL's user info ("scheme://user:password@host"), or "" when there is none.
function url_password(value,    authority, at, colon) {
  if (value !~ /^[A-Za-z][A-Za-z0-9+.-]*:\/\//) return ""
  authority = value
  sub(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "", authority)
  sub(/[\/?#].*$/, "", authority)
  at = 0
  while (match(substr(authority, at + 1), /@/)) at += RSTART
  if (at == 0) return ""
  colon = index(substr(authority, 1, at - 1), ":")
  return colon == 0 ? "" : substr(authority, colon + 1, at - colon - 1)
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
    key = toupper(key)
    value = line
    sub(/^[^=]*=[ \t]*/, "", value)
    secret = key ~ /(PASSWORD|SECRET|KEY|TOKEN|PASS|DSN|AUTH)$/
    quote = substr(value, 1, 1)
    # Closed on its own line with a comment after it (APP_NAME="Shop" # shown in mails): never the start of a value
    # that spans lines, which would swallow the keys after it unmasked (security review of the monitor applet).
    if ((quote == "\"" || quote == "\047") && value ~ ("^" quote "[^" quote "]*" quote "[ \t]+#")) {
      value = substr(value, 2)
      sub(quote ".*$", "", value)
      if (secret) keep(value)
      if (key ~ /URL$/) keep(url_password(value))
      continue
    }
    if ((quote == "\"" || quote == "\047") && value !~ ("^" quote ".*" quote "[ \t]*$")) {
      # A quoted value that goes on over the next lines, up to the line that ends with the same quote.
      if (secret) keep(substr(value, 2))
      while ((getline line < env) > 0) {
        sub(/\r$/, "", line)
        closing = line ~ (quote "[ \t]*$")
        if (closing) sub(quote "[ \t]*$", "", line)
        if (secret) keep(line)
        if (closing) break
      }
      continue
    }
    if (value ~ /^".*"[ \t]*$/ || value ~ /^\047.*\047[ \t]*$/) {
      sub(/[ \t]*$/, "", value)
      value = substr(value, 2, length(value) - 2)
    } else {
      sub(/[ \t]+#.*$/, "", value)
      sub(/[ \t]+$/, "", value)
    }
    if (secret) keep(value)
    if (key ~ /URL$/) keep(url_password(value))
  }
  close(env)
  # Longest first (insertion sort: a .env holds a few dozen values at most).
  for (i = 2; i <= n; i++) {
    value = secrets[i]
    for (j = i - 1; j >= 1 && length(secrets[j]) < length(value); j--) secrets[j + 1] = secrets[j]
    secrets[j + 1] = value
  }
}
{
  text = $0
  for (i = 1; i <= n; i++) {
    out = ""
    while ((at = index(text, secrets[i])) > 0) {
      out = out substr(text, 1, at - 1) "****"
      text = substr(text, at + length(secrets[i]))
    }
    text = out text
  }
  print text
  fflush()
}
