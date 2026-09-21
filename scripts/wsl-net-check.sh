#!/usr/bin/env bash
# wsl-net-check.sh —— 只读诊断 WSL 内环境是否能访问 npm / github（本机代理 502 是最大风险点）。
# 不产生任何副作用，可放心反复跑。
set -uo pipefail

echo "== 代理环境 =="
echo "HTTP_PROXY=$HTTP_PROXY"
echo "HTTPS_PROXY=$HTTPS_PROXY"
echo "NO_PROXY=$NO_PROXY"

echo "== DNS / 路由 =="
command -v getent >/dev/null 2>&1 && getent hosts nodejs.org github.com || echo "[!] getent 不可用"
command -v ip >/dev/null 2>&1 && ip route get 1.1.1.1 2>/dev/null | head -2 || true

echo "== 可达性（8s 超时） =="
for host in https://nodejs.org/dist/ https://github.com; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 8 "$host" 2>/dev/null || echo "ERR")
  echo "$host -> $code"
done

echo "== 已装工具 =="
for t in node npm python3 pip git xz curl; do
  if command -v "$t" >/dev/null 2>&1; then echo "[√] $t -> $($t --version 2>/dev/null | head -1)"; else echo "[ ] $t 未装"; fi
done

echo "== 结论 =="
echo "若 github/nodejs 返回非 200（尤其 502），说明本机代理拦截了 WSL 出站流量，"
echo "装机前需让 WSL 走直连或可用的代理（export HTTPS_PROXY= 或配置 NO_PROXY）。"
