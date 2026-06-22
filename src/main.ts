/**
 * CLI entry point.
 *
 * Usage:
 *   bun run src/main.ts \
 *     --wasm-path ./pkg/unicore_wasm_bg.wasm \
 *     --private-key "..." \
 *     --stuempno "2024xxxx" \
 *     --key "..." \
 *     --offset 0 \
 *     --encrypted "..." \
 *     [--token "xxx"] \
 *     [--output ./qr.png] \
 *     [--loop] \
 *     [--poll]
 *
 * All parameters come from the command line — no network requests
 * are made for parameter acquisition (except `queryQrcodeNotify`
 * polling when `--poll` and `--token` are both provided).
 */

import { OfflineCodeGenerator } from "./offline-code.js";
import type { CliArgs } from "./types.js";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

// ─── Argument parsing ───────────────────────────────────────────────────────

function parseArgs(argv: string[]): CliArgs {
  const args: Partial<CliArgs & { help: boolean }> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];

    switch (arg) {
      case "--help":
      case "-h":
        args.help = true;
        break;
      case "--wasm-path":
        args.wasmPath = next;
        i++;
        break;
      case "--private-key":
        args.privateKey = next;
        i++;
        break;
      case "--private-key-file":
        args.privateKey = readFileSync(next, "utf-8").trim();
        i++;
        break;
      case "--stuempno":
        args.stuempno = next;
        i++;
        break;
      case "--key":
        args.key = next;
        i++;
        break;
      case "--offset":
        args.offset = Number(next);
        i++;
        break;
      case "--encrypted":
        args.encrypted = next;
        i++;
        break;
      case "--token":
        args.token = next;
        i++;
        break;
      case "--base-url":
        args.baseUrl = next;
        i++;
        break;
      case "--output":
        args.output = next;
        i++;
        break;
      case "--width":
        args.width = Number(next);
        i++;
        break;
      case "--loop":
        args.loop = true;
        break;
      case "--poll":
        args.poll = true;
        break;
      default:
        console.error(`Unknown argument: ${arg}`);
        printUsage();
        process.exit(1);
    }
  }

  if (args.help) {
    printUsage();
    process.exit(0);
  }

  // Validate required args
  const required: (keyof CliArgs)[] = [
    "wasmPath",
    "privateKey",
    "stuempno",
    "key",
    "encrypted",
  ];
  const missing = required.filter((k) => !args[k]);
  if (missing.length > 0) {
    console.error("Missing required arguments:", missing.join(", "));
    printUsage();
    process.exit(1);
  }

  if (args.offset === undefined || isNaN(args.offset)) {
    args.offset = 0;
  }

  return args as CliArgs;
}

function printUsage(): void {
  console.log(`
Offline QR Code Generator (Bun + TypeScript)

Usage:
  bun run src/main.ts <required> [optional]

Required:
  --wasm-path <path>      Path to unicore_wasm_bg.wasm
  --private-key <str>     RSA private key (from /miniprogram/accountinfo)
  --private-key-file <p>  Read RSA private key from a PEM file (alternative to --private-key)
  --stuempno <str>        Student/employee number
  --key <str>             WASM context key (from /miniprogram/userKeyConfig)
  --encrypted <str>       Encrypted envelope (from /miniprogram/offlineUserKeyMeta)

Optional:
  --offset <num>          Server time offset in seconds (default: 0)
  --token <str>           Auth token for queryQrcodeNotify polling
  --base-url <url>        Service base URL (default: https://vcard.ustc.edu.cn/openservice)
  --output <path>         PNG output path (default: ./qr.png)
  --width <num>           QR width in pixels (default: 230)
  --loop                  Enable 30-second rolling code refresh
  --poll                  Enable 1.5s queryQrcodeNotify polling (requires --token)
  -h, --help              Show this help

Example:
  bun run src/main.ts \\
    --wasm-path ./pkg/unicore_wasm_bg.wasm \\
    --private-key "MIIEvQIB..." \\
    --stuempno "2024010001" \\
    --key "base64key==" \\
    --offset 0 \\
    --encrypted "base64encrypted==" \\
    --token "auth-token-here" \\
    --output ./qr.png \\
    --loop --online --poll
`);
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  // Resolve wasm path relative to CWD
  const wasmPath = resolve(args.wasmPath);
  const generator = new OfflineCodeGenerator({ ...args, wasmPath });

  try {
    await generator.initContext();
  } catch (err) {
    console.error("Failed to initialise context:", err);
    process.exit(1);
  }

  if (args.loop) {
    console.log("\n=== Starting rolling code loop (30s) ===\n");
    await generator.startLoop();

    // Keep process alive; exit on Ctrl+C
    process.on("SIGINT", () => {
      console.log("\n[main] SIGINT received — stopping");
      generator.stopLoop();
      process.exit(0);
    });
  } else {
    // Single-shot mode
    console.log("\n=== Single-shot generation ===\n");
    try {
      await generator.generateOne();
    } catch (err) {
      console.error("Generation failed:", err);
      process.exit(1);
    }
    console.log("\nDone. Use --loop for continuous rolling codes.");
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
