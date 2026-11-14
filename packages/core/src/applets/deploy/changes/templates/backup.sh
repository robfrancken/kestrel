# settings: engine={{engine}} database={{database}} keep={{keep}} schedule={{schedule}}{{pathSetting}}
{{#if socket}}
# The dump logs in through the database’s own socket as its admin: nothing here is a secret.
{{/if}}
{{#if sqlite}}
# The dump is sqlite3’s own backup of the file, run as the file’s owner: nothing here is a secret.
{{/if}}
set -Eeuo pipefail
umask 077
folder={{folder}}
name="{{database}}-$(date -u +%Y%m%d-%H%M%S).{{extension}}"
trap 'rm -f -- "$folder/.partial-$name"' EXIT
{{dump}} | gzip > "$folder/.partial-$name"
mv -f -- "$folder/.partial-$name" "$folder/$name"
find "$folder" -maxdepth 1 -type f -name '{{database}}-*.{{extension}}' -printf '%f\n' | sort -r | tail -n +{{next}} |
  while IFS= read -r old; do rm -f -- "$folder/$old"; done
