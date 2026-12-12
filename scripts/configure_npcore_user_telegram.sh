#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
set +x
test "$(id -u)" = 0
config=/etc/npcore/user-telegram.env
if [ -e "$config" ] || [ -L "$config" ]; then
    test -f "$config" && test ! -L "$config"
    test "$(stat -c '%u:%a' "$config")" = 0:600
    echo USER_TELEGRAM_CONFIG_EXISTS
    exit 0
fi
if ! test -t 0; then echo 'Run configuration in an interactive SSH terminal.' >&2; exit 2; fi
printf '%s\n' 'Use your own Telegram application credentials from my.telegram.org/apps.' 'These are not a Telegram account password or SMS code.'
read -r -p 'Telegram API ID: ' api_id
read -r -s -p 'Telegram API Hash: ' api_hash
printf '\n'
read -r -p 'Local SOCKS5 port (empty for direct connection): ' port
[[ "$api_id" =~ ^[1-9][0-9]{0,9}$ ]]
[[ "$api_hash" =~ ^[0-9a-fA-F]{32}$ ]]
if [ -n "$port" ]; then [[ "$port" =~ ^[0-9]{1,5}$ ]] && (( 10#$port>=1 && 10#$port<=65535 )); fi
install -d -m 700 /etc/npcore
tmp=$(mktemp /etc/npcore/.user-telegram.XXXXXX)
trap 'rm -f "$tmp"' EXIT
{
    printf 'NPCORE_USER_TELEGRAM_API_ID=%s\nNPCORE_USER_TELEGRAM_API_HASH=%s\n' "$api_id" "$api_hash"
    /usr/bin/python3 -c 'import os,base64;print("NPCORE_USER_TELEGRAM_SESSION_KEY="+base64.urlsafe_b64encode(os.urandom(32)).decode())'
    if [ -n "$port" ]; then printf 'NPCORE_USER_TELEGRAM_SOCKS_PORT=%s\n' "$port"; fi
} > "$tmp"
chmod 600 "$tmp"
ln "$tmp" "$config"
unset api_id api_hash port
echo USER_TELEGRAM_CONFIG_CREATED
