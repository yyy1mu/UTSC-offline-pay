# Offline QR Code Generator

用 TypeScript + Bun 复刻微信小程序 `wx51a6969188ccbac1`(中科大一卡通)的**离线码**生成逻辑。

原始算法(RSA-OAEP + AES-GCM + HMAC-SHA256 TOTP)封装在 `pkg/unicore_wasm_bg.wasm` 中,本项目保留了原始 WASM 二进制,仅重新实现了 JS 包装层(wasm-bindgen wbg imports)以脱离微信小程序运行环境。

## 项目结构

```
offline-code/
├── package.json
├── tsconfig.json
├── run.sh                 # 运行脚本(需自行填入参数)
├── README.md
├── pkg/
│   └── unicore_wasm_bg.wasm   # 原始 WASM 二进制(419 KB)
├── src/
│   ├── types.ts           # 类型定义
│   ├── wasm-loader.ts     # WASM 加载 + wbg imports 实现
│   ├── qrcode.ts          # QR 码 PNG 渲染
│   ├── api-client.ts      # HTTP 客户端(queryQrcodeNotify 轮询)
│   ├── offline-code.ts    # 核心逻辑 + 30秒滚码循环
│   └── main.ts            # CLI 入口
└── test/                  # 测试文件(含示例私钥和测试脚本)
    ├── private-key.pem
    ├── test-real-params.ts
    ├── test-loop.ts
    └── test-qr*.png
```

## 快速开始

### 1. 安装依赖

```bash
cd offline-code
bun install
```

### 2. 抓包获取参数

使用 [ProxyPin](https://github.com/wanghongenpin/proxypin)(iOS 抓包工具)抓取微信小程序的 HTTPS 请求。需要完成以下步骤:

1. iPhone 安装 ProxyPin,开启 HTTPS 抓包,安装并信任根证书
2. 手机连接 ProxyPin 代理
3. 打开微信,进入一卡通小程序并登录
4. 进入离线码页面,触发参数请求

需抓取的 4 个请求(按触发顺序):

| 序号 | 接口 | 提取字段 |
|---|---|---|
| 1 | `POST /wechatauth/token` | `data.token`(仅 `--poll` 时需要) |
| 2 | `POST /miniprogram/accountinfo` | `data.privateKey`, `data.stuempno` |
| 3 | `POST /miniprogram/userKeyConfig` | `data.key`, `data.offset` |
| 4 | `POST /miniprogram/offlineUserKeyMeta` | `data.encrypted` |

### 3. 填入参数并运行

将抓包得到的参数填入 `run.sh`,然后执行:

```bash
bash run.sh
```

或直接调用:

```bash
bun run src/main.ts \
  --wasm-path ./pkg/unicore_wasm_bg.wasm \
  --private-key-file test/private-key.pem \
  --stuempno "你的学号" \
  --key "从userKeyConfig提取" \
  --offset 0 \
  --encrypted "从offlineUserKeyMeta提取" \
  --output ./qr.png
```

生成的二维码会写入 `./qr.png`。

## CLI 参数

### 必需参数

| 参数 | 说明 | 来源接口 |
|---|---|---|
| `--wasm-path <path>` | WASM 文件路径 | 小程序包内 `pkg/unicore_wasm_bg.wasm` |
| `--private-key <str>` | RSA 私钥(PEM 格式) | `POST /miniprogram/accountinfo` → `data.privateKey` |
| `--private-key-file <path>` | 从 PEM 文件读取私钥(二选一) | 同上 |
| `--stuempno <str>` | 学号/工号 | `POST /miniprogram/accountinfo` → `data.stuempno` |
| `--key <str>` | WASM 上下文初始化密钥 | `POST /miniprogram/userKeyConfig` → `data.key` |
| `--encrypted <str>` | 加密的 TOTP 种子信封 | `POST /miniprogram/offlineUserKeyMeta` → `data.encrypted` |

### 可选参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--offset <num>` | `0` | 服务器时间补偿(秒),来自 `userKeyConfig` → `data.offset` |
| `--token <str>` | 无 | 鉴权 token,用于 `queryQrcodeNotify` 轮询 |
| `--base-url <url>` | `https://vcard.ustc.edu.cn/openservice` | 服务地址 |
| `--output <path>` | `./qr.png` | PNG 输出路径 |
| `--width <num>` | `230` | 二维码像素宽度 |
| `--loop` | 关 | 启用 30 秒自动滚码 |
| `--poll` | 关 | 启用 1.5 秒 `queryQrcodeNotify` 扫码轮询(需 `--token`) |

## 离线码生成原理

### 时间对齐机制(TOTP)

离线模式下,客户端和服务器通过以下方式对齐时间:

```
首次联网时:
  客户端发送本地时间 → userKeyConfig {systime: "20260622100132"}
  服务器返回 offset = server_time - client_time
  客户端缓存 offset

离线生成时:
  timestamp = floor(Date.now() / 1000) + offset
  counter   = floor(timestamp / 30)
  OTP       = HMAC-SHA256(seed, counter_be) → 截断 → 取模

  counter 与服务器算的 counter 一致 → OTP 一致 → 验证通过
```

TOTP 步长为 **30 秒**(WASM 内部硬编码),容错窗口 ±15 秒。

### 算法链路

```
create_context(key, stuempno)
  ├─ Base64 解码 key
  ├─ SHA-256 派生 AES 密钥
  ├─ AES-GCM 解密硬编码密文 → RSA 私钥(或上下文)
  └─ 绑定 stuempno 到全局 Context

generate_uniqrcode(encrypted, privateKey, timestamp)
  ├─ RSA-OAEP 解密 encrypted → TOTP seed
  ├─ counter = timestamp / 30
  ├─ HMAC-SHA256(seed, counter_be) → TOTP 值
  ├─ 组装 QrCodeMeta {version, expires, value:{id, value}}
  ├─ AES-GCM 加密 + 随机 nonce(防重放)
  └─ Base64url 编码 → QR 字符串
```

### 参数获取(一次性联网)

全部 5 个参数首次联网获取后,之后完全离线运行:

| 序号 | 接口 | 获取字段 | 频率 |
|---|---|---|---|
| 1 | `POST /wechatauth/token` | `token`(用于后续请求) | 1 次 |
| 2 | `POST /miniprogram/accountinfo` | `privateKey`, `stuempno` | 1 次 |
| 3 | `POST /miniprogram/userKeyConfig` | `key`, `offset` | 1 次 |
| 4 | `POST /miniprogram/offlineUserKeyMeta` | `encrypted` | 1 次 |

## 运行模式

### 单次生成

```bash
bun run src/main.ts ... (不带 --loop)
```

生成一个二维码写入 PNG 文件后退出。

### 持续滚码

```bash
bun run src/main.ts ... --loop
```

每 30 秒自动重新生成二维码并覆盖 PNG 文件。`Ctrl+C` 退出。

### 滚码 + 扫码轮询

```bash
bun run src/main.ts ... --loop --poll --token "<auth_token>"
```

在滚码基础上,每 1.5 秒向服务器轮询 `queryQrcodeNotify`,检测二维码是否被扫描消费。轮询结果:
- **无数据**:继续轮询(最多 20 次)
- **`wip`**:处理中,显示提示文字,10 秒倒计时后刷新
- **其他**:输出最终结果(消费成功/失败等)

## WASM 加载说明

原始小程序通过 `WXWebAssembly.instantiate(path)` 加载 WASM(微信特有 API)。本项目改用标准 `WebAssembly.instantiate(bytes, imports)`,并重新实现了 wasm-bindgen 的 35 个 `wbg.*` 回调:

- `__wbg_alert_*` → `console.log`
- `__wbg_now_*` → `Date.now()`
- `__wbg_crypto_*` → `globalThis.crypto`
- `__wbg_getRandomValues_*` → `crypto.getRandomValues`
- `__wbindgen_string_new` / `__wbindgen_object_drop_ref` → slab 对象表
- 其余回调映射到标准 JS API

WASM 内部算法(RSA/AES/TOTP)未做任何修改,直接复用原始二进制。

## 技术栈

- **运行时**:Bun 1.3+
- **语言**:TypeScript 5.6+(严格模式)
- **QR 渲染**:`qrcode` npm 包
- **WASM**:wabt 1.0.36 反汇编验证(开发时)
- **Rust 编译信息**:Rust 1.65.0 + wasm-bindgen 0.2.82
