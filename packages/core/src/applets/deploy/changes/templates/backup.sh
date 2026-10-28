# settings: engine={{engine}} database={{database}} keep={{keep}} schedule={{schedule}}
# The dump logs in through the database’s own socket as its admin: nothing here is a secret.
set -Eeuo pipefail
umask 077
folder={{folder}}
name="{{database}}-$(date -u +%Y%m%d-%H%M%S).sql.gz"
trap 'rm -f -- "$folder/.partial-$name"' EXIT
{{dump}} | gzip > "$folder/.partial-$name"
mv -f -- "$folder/.partial-$name" "$folder/$name"
find "$folder" -maxdepth 1 -type f -name '{{database}}-*.sql.gz' -printf '%f\n' | sort -r | tail -n +{{next}} |
  while IFS= read -r old; do rm -f -- "$folder/$old"; done
