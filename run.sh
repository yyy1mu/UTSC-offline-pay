#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

# ─── 参数说明 ──────────────────────────────────────────────────────────────
# privateKey : 来自 POST /miniprogram/accountinfo → data.privateKey
# stuempno   : 来自 POST /miniprogram/accountinfo → data.stuempno
# key        : 来自 POST /miniprogram/userKeyConfig → data.key
# offset     : 来自 POST /miniprogram/userKeyConfig → data.offset (秒)
# encrypted  : 来自 POST /miniprogram/offlineUserKeyMeta → data.encrypted
# ────────────────────────────────────────────────────────────────────────────

# 从 accountinfo 获取
STUEMPNO="你的学号"

# 从 userKeyConfig 获取
KEY="从userKeyConfig响应提取的key"
OFFSET=0

# 从 offlineUserKeyMeta 获取
ENCRYPTED="从offlineUserKeyMeta响应提取的encrypted"

# 固定配置
WASM_PATH="./pkg/unicore_wasm_bg.wasm"
OUTPUT="./qr.png"

# ─── 执行 ──────────────────────────────────────────────────────────────────

# 单次生成模式(默认)
bun run src/main.ts \
  --wasm-path "$WASM_PATH" \
  --private-key-file test/private-key.pem \
  --stuempno "$STUEMPNO" \
  --key "$KEY" \
  --offset "$OFFSET" \
  --encrypted "$ENCRYPTED" \
  --output "$OUTPUT"

# 持续滚码模式(取消下面注释即可)
# bun run src/main.ts \
#   --wasm-path "$WASM_PATH" \
#   --private-key-file test/private-key.pem \
#   --stuempno "$STUEMPNO" \
#   --key "$KEY" \
#   --offset "$OFFSET" \
#   --encrypted "$ENCRYPTED" \
#   --output "$OUTPUT" \
#   --loop
