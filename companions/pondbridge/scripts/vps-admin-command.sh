#!/bin/sh
set -eu
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

case "${SSH_ORIGINAL_COMMAND-}" in
  pondbridge-admin-check) printf 'pondbridge-admin-ready\n'; exit 0 ;;
  'pondbridge-admin-run '*) payload=${SSH_ORIGINAL_COMMAND#pondbridge-admin-run } ;;
  *) exit 1 ;;
esac
[ "${#payload}" -le 1600 ] || exit 1
case "$payload" in *[!a-zA-Z0-9+/=]*|'') exit 1 ;; esac
job=$(mktemp -d)
trap 'rm -rf -- "$job"' EXIT HUP INT TERM
printf '%s' "$payload" | base64 -d >"$job/command"
(
  status=0
  timeout -k 3 30 /bin/sh "$job/command" </dev/null || status=$?
  printf '%s' "$status" >"$job/status"
) 2>&1 | { head -c 2900 >"$job/output"; cat >/dev/null; }
printf 'pondbridge-admin-v1:%s\n' "$(cat "$job/status")"
cat "$job/output"
