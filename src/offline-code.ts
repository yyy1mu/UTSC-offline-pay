/**
 * Offline QR code generator — core logic.
 *
 * Faithfully replicates `pages/codefd/offline.js` from the
 * `wx51a6969188ccbac1` WeChat miniprogram, adapted for Bun.
 *
 * Lifecycle:
 *   1. `initContext()`  — load WASM, call `create_context(key, stuempno)`
 *   2. `generateOne()`  — call `generate_uniqrcode`, render PNG
 *   3. `startLoop()`    — 30-second rolling code + 1.5-second poll loop
 *   4. `stopLoop()`     — clean up all timers
 *
 * Offline mode only: each refresh uses `Date.now()/1000 + offset` and the
 * CLI-provided `encrypted` envelope, mirroring the miniprogram's
 * `getOfflineKey()` → `getCode(encrypted)` path.
 */

import {
  loadWasm,
  createContext,
  generateUniqrcode,
} from "./wasm-loader.js";
import { renderQrCode } from "./qrcode.js";
import { queryQrcodeNotify } from "./api-client.js";
import type { CliArgs, NotifyResult } from "./types.js";

/** Default QR refresh interval (ms), matches `refreshTime: 3e4`. */
const REFRESH_TIME = 30_000;

/** Default poll interval (ms), matches `timeoutSecend: 1500`. */
const POLL_INTERVAL = 1_500;

/** Max poll attempts per code, matches `TotalTimes = 30/1500*1000 = 20`. */
const MAX_POLL_TIMES = 20;

/** WIP countdown seconds (matches the 10-second timer in `useQrcodeResult`). */
const WIP_COUNTDOWN = 10;

/**
 * Core generator class.
 *
 * Usage:
 *   const gen = new OfflineCodeGenerator(args);
 *   await gen.initContext();
 *   await gen.generateOne();      // single shot
 *   gen.startLoop();              // or rolling loop
 */
export class OfflineCodeGenerator {
  private readonly args: Required<
    Pick<CliArgs, "wasmPath" | "privateKey" | "stuempno" | "key" | "offset" | "encrypted" | "output">
  > & Pick<CliArgs, "token" | "baseUrl" | "width" | "loop" | "poll">;

  // Timers
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private wipTimer: ReturnType<typeof setInterval> | null = null;

  // Poll state
  private currentTimes = 0;
  private currentQrcode = "";

  // Whether context has been initialised
  private initialised = false;

  constructor(args: CliArgs) {
    this.args = {
      wasmPath: args.wasmPath,
      privateKey: args.privateKey,
      stuempno: args.stuempno,
      key: args.key,
      offset: args.offset,
      encrypted: args.encrypted,
      output: args.output ?? "./qr.png",
      token: args.token,
      baseUrl: args.baseUrl,
      width: args.width,
      loop: args.loop,
      poll: args.poll,
    };
  }

  // ─── Phase 1: initialise WASM context ────────────────────────────────────

  /**
   * Load the WASM binary and initialise the context.
   * Mirrors `onLoad → initPage → initUniversity → initConfigKey`.
   */
  async initContext(): Promise<void> {
    console.log("[init] Loading WASM from:", this.args.wasmPath);
    await loadWasm(this.args.wasmPath);
    console.log("[init] WASM loaded successfully");

    console.log("[init] Creating context (create_context)");
    const ok = createContext(this.args.key, this.args.stuempno);
    if (!ok) {
      throw new Error(
        "create_context returned false — key or stuempno may be invalid",
      );
    }
    console.log("[init] Context created successfully");
    this.initialised = true;
  }

  // ─── Phase 2: generate a single QR code ──────────────────────────────────

  /**
   * Generate one QR code and write it to disk.
   * Mirrors `getCode → createQrcode` (offline path).
   *
   * The timestamp is always `Date.now()/1000 + offset` (local clock
   * compensated by the server-provided offset). The `encrypted` envelope
   * is the CLI-provided value.
   *
   * @returns The generated QR payload string.
   */
  async generateOne(): Promise<string> {
    if (!this.initialised) {
      throw new Error("Context not initialised — call initContext() first");
    }

    const timestamp = Math.floor(Date.now() / 1000) + this.args.offset;
    console.log(
      `[code] timestamp=${timestamp} (local+offset=${this.args.offset})`,
    );

    let qrPayload: string;
    try {
      qrPayload = generateUniqrcode(
        this.args.encrypted,
        this.args.privateKey,
        timestamp,
      );
    } catch (err) {
      console.error("[code] generate_uniqrcode failed:", String(err).slice(0, 80));
      throw err;
    }

    // Render to PNG
    const outPath = await renderQrCode(qrPayload, {
      output: this.args.output,
      width: this.args.width,
    });
    console.log(`[code] PNG written to ${outPath}`);
    console.log(`[code] QR payload: ${qrPayload.slice(0, 60)}${qrPayload.length > 60 ? "…" : ""}`);

    return qrPayload;
  }

  // ─── Phase 3: rolling code loop + poll loop ──────────────────────────────

  /**
   * Start the 30-second rolling code loop and (optionally) the
   * 1.5-second `queryQrcodeNotify` poll loop.
   *
   * Mirrors `createQrcode`'s callback:
   *   `timeoutQrcode = setTimeout(initQrcode, refreshTime)`
   *   `timeoutResult = setTimeout(useQrcodeResult, timeoutSecend)`
   */
  async startLoop(): Promise<void> {
    // Generate the first code immediately.
    await this.refreshAndGenerate();

    // Schedule rolling refresh (every 30s).
    this.scheduleRefresh();

    // Start poll loop if enabled.
    if (this.args.poll && this.args.token) {
      this.schedulePoll();
    } else if (this.args.poll && !this.args.token) {
      console.warn("[loop] poll requested but no token provided — skipping poll");
    }
  }

  /**
   * Generate one QR code and update the loop state.
   * Used by both `startLoop` (first code) and `scheduleRefresh` (each 30s).
   */
  private async refreshAndGenerate(): Promise<string> {
    const qr = await this.generateOne();
    this.currentQrcode = qr;
    this.currentTimes = 0;
    return qr;
  }

  /** Schedule the next 30-second code refresh. */
  private scheduleRefresh(): void {
    this.refreshTimer = setTimeout(async () => {
      console.log("\n[loop] === 30s refresh ===");
      // Clear any pending poll state.
      this.clearPollTimer();
      this.clearWipTimer();

      try {
        await this.refreshAndGenerate();
      } catch (err) {
        console.error("[loop] refresh failed:", String(err).slice(0, 80));
      }

      // Schedule next refresh.
      this.scheduleRefresh();

      // Restart poll if enabled.
      if (this.args.poll && this.args.token) {
        this.schedulePoll();
      }
    }, REFRESH_TIME);
  }

  /** Schedule the next 1.5-second poll. */
  private schedulePoll(): void {
    this.pollTimer = setTimeout(() => this.doPoll(), POLL_INTERVAL);
  }

  /** Clear the poll timer. */
  private clearPollTimer(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /** Clear the WIP countdown timer. */
  private clearWipTimer(): void {
    if (this.wipTimer) {
      clearInterval(this.wipTimer);
      this.wipTimer = null;
    }
  }

  /**
   * Execute one poll iteration.
   * Mirrors `useQrcodeResult()`.
   */
  private async doPoll(): Promise<void> {
    if (this.currentTimes >= MAX_POLL_TIMES) {
      console.log("[poll] Reached max poll attempts (20) — stopping until next refresh");
      this.clearPollTimer();
      return;
    }

    this.currentTimes++;
    const attempt = this.currentTimes;

    let result: NotifyResult | null = null;
    try {
      result = await queryQrcodeNotify(
        this.currentQrcode,
        this.args.baseUrl,
        this.args.token,
      );
    } catch {
      // Network error — immediately retry (mirrors `else e.useQrcodeResult()`)
      this.schedulePoll();
      return;
    }

    if (result === null) {
      // No actionable data — continue polling.
      this.schedulePoll();
      return;
    }

    if (result.notifyStatus === "wip") {
      // Processing — start 10s countdown if not already running.
      if (this.wipTimer) {
        console.log(`[poll] #${attempt} wip: ${result.notifyContent}`);
      } else {
        console.log(`[poll] #${attempt} wip: ${result.notifyContent} (starting 10s countdown)`);
        let secs = WIP_COUNTDOWN;
        this.wipTimer = setInterval(() => {
          console.log(`[poll] wip countdown: ${secs}s`);
          if (--secs <= 0) {
            this.clearWipTimer();
            console.log("[poll] wip countdown ended — will refresh on next cycle");
          }
        }, 1000);
      }
      // Continue polling.
      this.schedulePoll();
      return;
    }

    // Terminal state — output result and stop polling.
    this.clearWipTimer();
    this.clearPollTimer();
    console.log(`[poll] #${attempt} RESULT:`);
    console.log(`  notifyStatus:  ${result.notifyStatus}`);
    console.log(`  notifyContent: ${result.notifyContent}`);
    console.log(`  notifyType:    ${result.notifyType}`);
  }

  // ─── Phase 4: cleanup ────────────────────────────────────────────────────

  /**
   * Stop all timers and clean up.
   * Mirrors `onUnload`.
   */
  stopLoop(): void {
    this.clearPollTimer();
    this.clearWipTimer();
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    console.log("[loop] Stopped all timers");
  }
}
