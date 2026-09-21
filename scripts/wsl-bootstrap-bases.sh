#!/usr/bin/env bash
# wsl-bootstrap-bases.sh —— 在 WSL2 发行版内安装 OpenClaw / Hermes 的最小装机脚本。
# 注意：本脚本必须在 WSL 里跑（wsl.exe 在部分沙箱被禁，本机无法直接调用）。
# 装机前先跑 wsl-net-check.sh 确认网络可达。
set -euo pipefail

echo "== 0/6 确认发行版 =="
command -v lsb_release >/dev/null 2>&1 || { echo "[x] 请在 WSL  Ubuntu/Debian 内运行"; exit 1; }

echo "== 1/6 Node.js 架构映射 =="
RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *) echo "[x] 未支持的架构 $RAW_ARCH"; exit 1 ;;
esac
echo "[√] $RAW_ARCH -> Node 包架构 $NODE_ARCH"

echo "== 2/6 选压缩格式（有 xz 用 .tar.xz，否则 .tar.gz） =="
if command -v xz >/dev/null 2>&1; then EXT="tar.xz"; else EXT="tar.gz"; fi
echo "[√] 使用 .$EXT"

echo "== 3/6 安装 Node $NODE_ARCH =="
if ! command -v node >/dev/null 2>&1; then
  NODE_VER="22.22.2"
  URL="https://nodejs.org/dist/v${NODE_VER}/node-v${NODE_VER}-linux-${NODE_ARCH}.${EXT}"
  echo "下载 $URL"
  curl -fsSL "$URL" -o "/tmp/node.$EXT"
  sudo mkdir -p /usr/local/node && (cd /usr/local/node && sudo tar -xf "/tmp/node.$EXT" --strip-components=1)
  export PATH="/usr/local/node/bin:$PATH"
fi
node -v

echo "== 4/6 安装 OpenClaw（非交互） =="
npm install -g openclaw --no-onboard --no-prompt 2>&1 | tail -5 || echo "[!] OpenClaw 安装失败，见上方日志"

echo "== 5/6 安装 Hermes Agent（非交互） =="
pip install --break-system-packages hermes-agent --skip-setup --non-interactive 2>&1 | tail -5 || \
  python3 -m pip install hermes-agent --skip-setup --non-interactive 2>&1 | tail -5 || \
  echo "[!] Hermes 安装失败，见上方日志"

echo "== 6/6 关回环鉴权 + 健康检查 =="
# OpenClaw 关回环鉴权即零改动对接（gateway.auth.mode:none）；Hermes 强制 Bearer（API_SERVER_KEY）
mkdir -p ~/.openclaw
cat > ~/.openclaw/openclaw.json <<'JSON'
{ "gateway": { "mode": "local", "auth": { "mode": "none" }, "http": { "endpoints": { "chatCompletions": { "enabled": true } } } } }
JSON
echo "[√] 已写入 gateway.auth.mode:none + chatCompletions.enabled:true"

echo "== 完成 =="
echo "下一步：起 OpenClaw（gateway run --port 18790 --bind loopback --auth none），"
echo "再用 scripts/verify-agent-bridge.cjs --endpoint http://127.0.0.1:18790/v1 --model openclaw 跑五项检查。"
