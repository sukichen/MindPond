#!/bin/sh
set -eu
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

[ "$(id -u)" -eq 0 ] || { echo 'Run from the VPS root console.' >&2; exit 1; }
key=${1-}
printf '%s\n' "$key" | grep -Exq 'ssh-ed25519 [A-Za-z0-9+/]{68}' || { echo 'Expected one Ed25519 public key.' >&2; exit 1; }
command_path=/usr/local/sbin/pondbridge-wg-status
authorized=/root/.ssh/authorized_keys
entry="restrict,command=\"$command_path\" $key pondbridge-wg-status"

install -d -m 700 /root/.ssh
if [ -e "$authorized" ]; then
  [ -f "$authorized" ] && [ ! -L "$authorized" ] || exit 1
  if grep -Fq " ${key#ssh-ed25519 }" "$authorized" && ! grep -Fxq "$entry" "$authorized"; then
    echo 'This key is already present with different restrictions.' >&2
    exit 1
  fi
fi

tmp=$(mktemp /usr/local/sbin/.pondbridge-wg-status.XXXXXX)
manager_tmp=$(mktemp /usr/local/sbin/.pondbridge-wg-manage.XXXXXX)
trap 'rm -f "$tmp" "$manager_tmp"' EXIT HUP INT TERM
cat "$(dirname "$0")/vps-wireguard.sh" >"$manager_tmp"
chmod 700 "$manager_tmp"
mv -fT "$manager_tmp" /usr/local/sbin/pondbridge-wg-manage
cat >"$tmp" <<'CHECK'
#!/bin/sh
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
case "${SSH_ORIGINAL_COMMAND-}" in
  pondbridge-wg-status) ;;
  pondbridge-wg-restore) exec /usr/local/sbin/pondbridge-wg-manage restore ;;
  'pondbridge-wg-deploy '*) exec /usr/local/sbin/pondbridge-wg-manage deploy "${SSH_ORIGINAL_COMMAND#pondbridge-wg-deploy }" ;;
  *) exit 1 ;;
esac
port=$(wg show wg0 listen-port 2>/dev/null) || port=unknown
peer=unknown
handshake=unknown
if peers=$(wg show wg0 allowed-ips 2>/dev/null); then
  peer_key=$(printf '%s\n' "$peers" | awk '{for(i=2;i<=NF;i++) if ($i ~ /^10[.]0[.]1[.]2\/(24|32),?$/) {print $1; exit}}')
  if [ -n "$peer_key" ]; then
    peer=present
    handshake=$(wg show wg0 latest-handshakes 2>/dev/null | awk -v key="$peer_key" '$1==key && $2 ~ /^[0-9]+$/ {print $2; exit}')
    handshake=${handshake:-unknown}
  else
    peer=absent
  fi
fi

forward=unknown
if [ "$port" = 45000 ]; then
  forward=direct
elif rules=$(iptables -w 2 -t nat -S 2>/dev/null); then
  forward=$(printf '%s\n' "$rules" | awk '
    { udp=0; port=0; target=""; dest="";
      for(i=1;i<NF;i++) {
        if ($i=="-p" && $(i+1)=="udp") udp=1;
        if ($i=="--dport" && $(i+1)=="45000") port=1;
        if ($i=="-j") target=$(i+1);
        if ($i=="--to-ports" || $i=="--to-destination") dest=$(i+1);
      }
      if (udp && port && (target=="REDIRECT" || target=="DNAT")) {
        sub(/^.*:/,"",dest);
        print (dest ~ /^[0-9]+$/ ? dest : "unknown");
        found=1; exit;
      }
    }
    END {if (!found) print "absent"}
  ')
fi
managed=inactive
managed_handshake=unknown
if wg show wg-pond listen-port >/dev/null 2>&1; then
  managed=active
  managed_handshake=$(wg show wg-pond latest-handshakes 2>/dev/null | awk 'NF==2 && $2 ~ /^[0-9]+$/ {print $2; exit}')
  managed_handshake=${managed_handshake:-unknown}
fi
printf 'pondbridge-wg-v1\nport=%s\npeer=%s\nhandshake=%s\nudp45000=%s\nwgpond=%s\nwgpond_handshake=%s\n' "$port" "$peer" "$handshake" "$forward" "$managed" "$managed_handshake"
CHECK
chmod 755 "$tmp"
mv -fT "$tmp" "$command_path"
if ! grep -Fxq "$entry" "$authorized" 2>/dev/null; then
  printf '\n%s\n' "$entry" >>"$authorized"
fi
chmod 600 "$authorized"
SSH_ORIGINAL_COMMAND=pondbridge-wg-status "$command_path"
