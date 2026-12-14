#!/usr/bin/env bash
set -euo pipefail
cd "$HOME/apps/market-breadth"
compose=(sudo docker compose -f compose.yaml -f compose.public-ip.yaml)
read -rp '登录手机号（原账号请用原手机号）: ' phone
[[ $phone =~ ^1[3-9][0-9]{9}$ ]] || exit 1
read -rsp '设置密码（10 至 128 个字符）: ' pass
echo
read -rsp '再次输入密码: ' repeat
echo
[[ $pass == "$repeat" && ${#pass} -ge 10 && ${#pass} -le 128 ]] || { echo '密码长度不符或两次输入不一致'; exit 1; }
unset repeat
sudo -v
sed -i 's/^DEEPSEEK_MODEL=.*/DEEPSEEK_MODEL=deepseek-v4-pro/;s/^OTP_MODE=.*/OTP_MODE=password/' .env
"${compose[@]}" build web
printf '%s' "$pass" | "${compose[@]}" run --rm -T --no-deps web node scripts/set-password.mjs "$phone"
unset pass
"${compose[@]}" up -d --no-deps --force-recreate web
for i in {1..30}; do
  if curl -fsS http://127.0.0.1:3001/api/auth/capabilities 2>/dev/null | grep -q '"passwordLogin":true'; then
    echo '密码登录已启用'
    exit 0
  fi
  sleep 2
done
echo '登录服务未就绪，请查看 web 日志'
exit 1
