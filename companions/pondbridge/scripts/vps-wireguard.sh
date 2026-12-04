#!/bin/sh
# Installed on the VPS. Only the forced SSH command calls this script.
set -eu
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

unit=wg-quick@wg-pond.service
config=/etc/wireguard/wg-pond.conf
marker='# Managed by Pondbridge'
port=45100

fail() { printf 'pondbridge-vpn-error:%s\n' "$1"; exit 0; }
valid_key() { printf '%s\n' "$1" | grep -Exq '[A-Za-z0-9+/]{43}='; }

case "${1-}" in
  firewall-up|firewall-down)
    [ "$#" -eq 2 ] && printf '%s\n' "$2" | grep -Exq '[A-Za-z0-9_.-]{1,15}' || exit 1
    wan=$2
    rule() {
      table=$1; shift
      chain=$1; shift
      if [ "$mode" = firewall-up ]; then
        iptables -w 3 -t "$table" -C "$chain" "$@" 2>/dev/null ||
          iptables -w 3 -t "$table" -I "$chain" 1 "$@"
      else
        if iptables -w 3 -t "$table" -C "$chain" "$@" 2>/dev/null; then
          iptables -w 3 -t "$table" -D "$chain" "$@"
        fi
      fi
    }
    mode=$1
    rule filter INPUT -p udp --dport "$port" -m comment --comment pondbridge-wg -j ACCEPT
    rule filter FORWARD -i wg-pond -o "$wan" -s 10.87.80.2/32 ! -d 169.254.0.0/16 -m comment --comment pondbridge-wg -j ACCEPT
    rule filter FORWARD -i "$wan" -o wg-pond -d 10.87.80.2/32 -m conntrack --ctstate RELATED,ESTABLISHED -m comment --comment pondbridge-wg -j ACCEPT
    rule nat POSTROUTING -s 10.87.80.2/32 -o "$wan" -m comment --comment pondbridge-wg -j MASQUERADE
    exit 0
    ;;
esac

exec 9>/run/lock/pondbridge-wireguard
flock -n 9 || fail busy
case "${1-}" in
  restore)
    [ "$#" -eq 1 ] || fail invalid
    if ! wg show wg0 listen-port >/dev/null 2>&1; then
      [ -f /etc/wireguard/wg0.conf ] && [ ! -L /etc/wireguard/wg0.conf ] || fail old_config_missing
      systemctl start wg-quick@wg0.service >/dev/null 2>&1 || fail old_start_failed
    fi
    port=$(wg show wg0 listen-port 2>/dev/null) || fail old_start_failed
    printf 'pondbridge-vpn-restored:%s\n' "$port"
    ;;
  deploy)
    [ "$#" -eq 2 ] && valid_key "$2" || fail invalid
    phone_key=$2
    for bin in wg wg-quick ip iptables ss systemctl; do command -v "$bin" >/dev/null || fail tools_missing; done
    [ "$(cat /proc/sys/net/ipv4/ip_forward)" = 1 ] || fail forwarding_disabled
    if [ -e "$config" ] || [ -L "$config" ]; then
      [ -f "$config" ] && [ ! -L "$config" ] && grep -Fxq "$marker" "$config" || fail existing_config
      grep -Fxq "PublicKey = $phone_key" "$config" || fail different_peer
    else
      ip link show dev wg-pond >/dev/null 2>&1 && fail existing_config
      sockets=$(ss -H -lun "sport = :$port") || fail inspect_failed
      [ -z "$sockets" ] || fail port_in_use
      routes=$(ip -4 route show table all match 10.87.80.0/24) || fail inspect_failed
      [ -z "$(printf '%s\n' "$routes" | awk '$1!="default" && NF')" ] || fail route_conflict
      wan=$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<NF;i++)if($i=="dev"){print $(i+1);exit}}')
      printf '%s\n' "$wan" | grep -Exq '[A-Za-z0-9_.-]{1,15}' || fail no_uplink
      install -d -m 700 /etc/wireguard
      tmp=$(mktemp /etc/wireguard/.pondbridge.XXXXXX)
      trap 'rm -f "$tmp"' EXIT
      private=$(wg genkey) || fail keygen_failed
      valid_key "$private" || fail keygen_failed
      cat >"$tmp" <<CONFIG
$marker
[Interface]
Address = 10.87.80.1/24
ListenPort = $port
PrivateKey = $private
PostUp = /usr/local/sbin/pondbridge-wg-manage firewall-up $wan
PreDown = /usr/local/sbin/pondbridge-wg-manage firewall-down $wan

[Peer]
PublicKey = $phone_key
AllowedIPs = 10.87.80.2/32
CONFIG
      ln -T -- "$tmp" "$config" || fail existing_config
    fi
    # On failed startup, wg-quick may tear down the interface without running
    # PreDown. Remove the exact rules belonging to this configuration.
    if ! systemctl enable --now "$unit" >/dev/null 2>&1 ||
       ! systemctl is-active --quiet "$unit"; then
      systemctl disable --now "$unit" >/dev/null 2>&1 || :
      wan=$(awk '/^PostUp = .* firewall-up [A-Za-z0-9_.-]+$/ {print $NF}' "$config")
      [ -z "$wan" ] || "$0" firewall-down "$wan" >/dev/null 2>&1 || :
      fail new_start_failed
    fi
    public=$(wg show wg-pond public-key 2>/dev/null) || fail new_unverified
    listening=$(wg show wg-pond listen-port 2>/dev/null) || fail new_unverified
    [ "$listening" = "$port" ] && valid_key "$public" || fail new_unverified
    printf 'pondbridge-vpn-deployed:%s\n' "$public"
    ;;
  *) fail invalid ;;
esac
