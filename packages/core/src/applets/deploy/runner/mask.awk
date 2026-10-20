# The deploy output mask (deploy applet design §3.4, DEPLOY-14), run on the server: awk -v env=<shared/.env> -f mask.awk.
# It reads the .env file first and keeps the values of keys ending in PASSWORD, SECRET, KEY, TOKEN, PASS, DSN or AUTH
# that are 6 characters or longer; then it copies its input, line by line, with each of those values replaced by ****.
# Values are matched as plain text (index), never as patterns. POSIX awk only: Ubuntu's mawk runs it.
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
    if (value ~ /^".*"[ \t]*$/ || value ~ /^\047.*\047[ \t]*$/) {
      sub(/[ \t]*$/, "", value)
      value = substr(value, 2, length(value) - 2)
    } else {
      sub(/[ \t]+#.*$/, "", value)
      sub(/[ \t]+$/, "", value)
    }
    if (toupper(key) ~ /(PASSWORD|SECRET|KEY|TOKEN|PASS|DSN|AUTH)$/ && length(value) >= 6) secrets[++n] = value
  }
  close(env)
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
