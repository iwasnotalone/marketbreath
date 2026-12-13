#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
test -f compose.yaml || { echo 'Run this script from the application deployment directory.'; exit 1; }
if [ -e Caddyfile.ip ]; then
  echo 'Caddyfile.ip already exists; preserving existing configuration.'
  exit 1
fi
sudo docker pull caddy:2
echo 'Choose a NEW website access password (not your API key or server password).'
read -r -s -p 'Website password (at least 12 characters): ' website_password
printf '\n'
if [ "${#website_password}" -lt 12 ]; then
  echo 'Please use at least 12 characters.'
  exit 1
fi
password_hash=$(printf '%s\n' "$website_password" | sudo docker run --rm -i --entrypoint sh caddy:2 -c 'IFS= read -r password; exec caddy hash-password --plaintext "$password"')
unset website_password
if [[ ! "$password_hash" =~ ^\$2[aby]\$ ]]; then
  echo 'Password hashing failed; no configuration written.'
  exit 1
fi
umask 077
cat > Caddyfile.ip <<EOF
https://47.116.178.117 {
    tls internal
    basic_auth {
        admin ${password_hash}
    }
    reverse_proxy web:3001 {
        flush_interval -1
    }
}
EOF
sudo docker compose -f compose.yaml -f compose.public-ip.yaml run --rm --no-deps gateway caddy validate --config /etc/caddy/Caddyfile
sudo docker compose -f compose.yaml -f compose.public-ip.yaml up -d --no-build
echo 'Public entry: https://47.116.178.117 | Website user: admin'
echo 'Self-issued certificate: browser trust warning is expected. Open TCP 443 in the cloud firewall.'
