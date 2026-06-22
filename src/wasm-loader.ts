/**
 * WASM loader for `unicore_wasm_bg.wasm`.
 *
 * This module reimplements the wasm-bindgen JavaScript glue layer
 * (originally `pkg/unicore_wasm.js`) so that the same WASM binary can
 * run under Bun without depending on WeChat's `WXWebAssembly` global
 * or the Babel runtime helpers.
 *
 * Only the three exported functions needed by the offline-code generator
 * are exposed:
 *   - `loadWasm(path)`      — load and instantiate the binary
 *   - `createContext(k, s)` — initialise the WASM context
 *   - `generateUniqrcode(e, k, t)` — produce a QR payload string
 *
 * The algorithm (RSA-OAEP + AES-GCM + HMAC-SHA256 TOTP) lives entirely
 * inside the WASM binary and is NOT reimplemented here.
 */

import { readFileSync } from "node:fs";

// ─── WASM types (relaxed to avoid lib mismatches) ───────────────────────────
/** A WASM module's exports — a bag of functions and memories. */
type WasmExports = Record<string, (...args: number[]) => number | void> & {
  memory?: WebAssembly.Memory;
};
type WasmImports = Record<string, Record<string, unknown>>;

// ─── wasm-bindgen slab (JS object reference table) ───────────────────────────
// The slab pre-fills 36 slots: 0..31 = undefined, 32 = undefined,
// 33 = null, 34 = true, 35 = false.  Index ≥ 36 are user objects.

const slab: unknown[] = new Array(32).fill(undefined);
slab.push(undefined, null, true, false);
let slabFreeHead = slab.length; // 36

function slabAdd(obj: unknown): number {
  if (slabFreeHead === slab.length) slab.push(slab.length + 1);
  const idx = slabFreeHead;
  slabFreeHead = slab[idx] as number;
  slab[idx] = obj;
  return idx;
}

function slabGet(idx: number): unknown {
  return slab[idx];
}

function slabDrop(idx: number): unknown {
  const obj = slab[idx];
  if (idx >= 36) {
    slab[idx] = slabFreeHead;
    slabFreeHead = idx;
  }
  return obj;
}

// ─── UTF-8 codec & memory views ──────────────────────────────────────────────

const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
textDecoder.decode(); // warm up
const textEncoder = new TextEncoder("utf-8");

/** Side-effect: set by `passStringToWasm`, read by callers (mirrors `var l`). */
let encodedLength = 0;

let cachedUint8: Uint8Array = new Uint8Array();
let cachedInt32: Int32Array = new Int32Array();

/** WASM module exports (assigned by `loadWasm`). */
let wasm: WasmExports;

function getUint8(): Uint8Array {
  if (cachedUint8.byteLength === 0) {
    cachedUint8 = new Uint8Array((wasm.memory as WebAssembly.Memory).buffer);
  }
  return cachedUint8;
}

function getInt32(): Int32Array {
  if (cachedInt32.byteLength === 0) {
    cachedInt32 = new Int32Array((wasm.memory as WebAssembly.Memory).buffer);
  }
  return cachedInt32;
}

/** Decode a UTF-8 string from WASM memory at `[ptr, ptr+len)`. */
function getStringFromWasm(ptr: number, len: number): string {
  return textDecoder.decode(getUint8().subarray(ptr, ptr + len));
}

/**
 * Encode `str` into WASM memory.
 * Returns the pointer; sets `encodedLength` as a side effect.
 * Mirrors the original `p(n, malloc, realloc)`.
 */
function passStringToWasm(
  str: string,
  malloc: (n: number) => number,
  realloc?: (ptr: number, oldSize: number, newSize: number) => number,
): number {
  if (realloc === undefined) {
    const bytes = textEncoder.encode(str);
    const ptr = malloc(bytes.length);
    getUint8().subarray(ptr, ptr + bytes.length).set(bytes);
    encodedLength = bytes.length;
    return ptr;
  }
  // realloc path — handle multi-byte chars progressively
  let len = str.length;
  let ptr = malloc(len);
  const mem = getUint8();
  let i = 0;
  for (; i < len; i++) {
    const code = str.charCodeAt(i);
    if (code > 127) break;
    mem[ptr + i] = code;
  }
  if (i !== len) {
    if (i !== 0) str = str.slice(i);
    ptr = realloc(ptr, len, (len = i + 3 * str.length));
    const view = getUint8().subarray(ptr + i, ptr + len);
    i += (textEncoder.encodeInto?.(str, view) ??
      (() => {
        const enc = textEncoder.encode(str);
        view.set(enc);
        return { read: str.length, written: enc.length } as {
          read: number;
          written: number;
        };
      })()).written;
  }
  encodedLength = i;
  return ptr;
}

/** Return a byte slice of WASM memory (used by `randomFillSync`). */
function getSlice(ptr: number, len: number): Uint8Array {
  return getUint8().subarray(ptr / 1, ptr / 1 + len);
}

/** try/catch wrapper that stores thrown exceptions via `__wbindgen_exn_store`. */
function tryStore<T>(fn: (...args: number[]) => T, args: IArguments): T {
  try {
    return fn.apply(undefined, args as unknown as number[]);
  } catch (err) {
    (wasm.__wbindgen_exn_store as (n: number) => void)(slabAdd(err));
    return undefined as unknown as T;
  }
}

// ─── wbg imports object (mirrors `k()` in the original) ─────────────────────

function buildImports(): WasmImports {
  const wbg: Record<string, unknown> = {};

  wbg.__wbg_alert_dd83a0ac13bdda71 = (n: number, e: number) => {
    console.log(getStringFromWasm(n, e));
  };

  wbg.__wbg_now_b4429909eae1effe =
    typeof Date.now === "function"
      ? Date.now
      : (() => {
          throw new Error("Date.now is not defined");
        })();

  wbg.__wbg_log_86ffe852ec4efe0e = (n: number, e: number) => {
    console.log(getStringFromWasm(n, e));
  };

  wbg.__wbindgen_error_new = (n: number, e: number) => {
    return slabAdd(new Error(getStringFromWasm(n, e)));
  };

  wbg.__wbg_new_693216e109162396 = () => {
    return slabAdd(new Error());
  };

  wbg.__wbg_stack_0ddaca5d1abfb52f = (n: number, e: number) => {
    const stack = (slabGet(e) as Error).stack ?? "";
    const ptr = passStringToWasm(
      stack,
      wasm.__wbindgen_malloc as (n: number) => number,
      wasm.__wbindgen_realloc as (
        p: number,
        old: number,
        newSize: number,
      ) => number,
    );
    getInt32()[(n / 4) + 1] = encodedLength;
    getInt32()[(n / 4) + 0] = ptr;
  };

  wbg.__wbg_error_09919627ac0992f5 = (n: number, e: number) => {
    try {
      console.error(getStringFromWasm(n, e));
    } finally {
      (wasm.__wbindgen_free as (p: number, l: number) => void)(n, e);
    }
  };

  wbg.__wbindgen_object_drop_ref = (n: number) => {
    slabDrop(n);
  };

  wbg.__wbg_crypto_8fd02d72c4ba6c5c = (n: number) => {
    return slabAdd((slabGet(n) as { crypto: Crypto }).crypto);
  };

  wbg.__wbindgen_is_object = (n: number) => {
    const r = slabGet(n);
    return typeof r === "object" && r !== null;
  };

  wbg.__wbg_process_bd02d71a65cf734c = (n: number) => {
    return slabAdd((slabGet(n) as { process: unknown }).process);
  };

  wbg.__wbg_versions_1d70d407cb23129d = (n: number) => {
    return slabAdd((slabGet(n) as { versions: unknown }).versions);
  };

  wbg.__wbg_node_0091cdf1ffa73e4d = (n: number) => {
    return slabAdd((slabGet(n) as { node: unknown }).node);
  };

  wbg.__wbindgen_is_string = (n: number) => {
    return typeof slabGet(n) === "string";
  };

  wbg.__wbg_msCrypto_7e1e6014bddd75de = (n: number) => {
    return slabAdd((slabGet(n) as { msCrypto: unknown }).msCrypto);
  };

  wbg.__wbg_require_b06abd91965488c8 = function () {
    return tryStore(() => {
      // In Bun, `module.require` may not exist in ESM context.
      // Return a noop require to satisfy the wasm's environment probe.
      return slabAdd(
        typeof globalThis.require === "function"
          ? globalThis.require
          : ((mod: string) => ({})) as NodeRequire,
      );
    }, arguments);
  };

  wbg.__wbindgen_is_function = (n: number) => {
    return typeof slabGet(n) === "function";
  };

  wbg.__wbindgen_string_new = (n: number, e: number) => {
    return slabAdd(getStringFromWasm(n, e));
  };

  wbg.__wbg_getRandomValues_f308e7233e5601b7 = function () {
    return tryStore((n: number, e: number) => {
      (slabGet(n) as Crypto).getRandomValues(slabGet(e) as ArrayBufferView);
    }, arguments);
  };

  wbg.__wbg_randomFillSync_f20541303a990429 = function () {
    return tryStore((n: number, e: number, r: number) => {
      (slabGet(n) as { randomFillSync: (b: Uint8Array) => void }).randomFillSync(
        getSlice(e, r),
      );
    }, arguments);
  };

  wbg.__wbg_newnoargs_971e9a5abe185139 = (n: number, e: number) => {
    return slabAdd(new Function(getStringFromWasm(n, e)));
  };

  wbg.__wbg_call_33d7bcddbbfa394a = function () {
    return tryStore((n: number, e: number) => {
      return slabAdd((slabGet(n) as Function).call(slabGet(e)));
    }, arguments);
  };

  wbg.__wbindgen_object_clone_ref = (n: number) => {
    return slabAdd(slabGet(n));
  };

  wbg.__wbg_self_fd00a1ef86d1b2ed = function () {
    return tryStore(() => slabAdd((globalThis as { self?: unknown }).self ?? globalThis), arguments);
  };

  wbg.__wbg_window_6f6e346d8bbd61d7 = function () {
    return tryStore(
      () => slabAdd((globalThis as { window?: unknown }).window ?? globalThis),
      arguments,
    );
  };

  wbg.__wbg_globalThis_3348936ac49df00a = function () {
    return tryStore(
      () => slabAdd((globalThis as { globalThis: unknown }).globalThis),
      arguments,
    );
  };

  wbg.__wbg_global_67175caf56f55ca9 = function () {
    return tryStore(
      () => slabAdd((globalThis as { global: unknown }).global ?? globalThis),
      arguments,
    );
  };

  wbg.__wbindgen_is_undefined = (n: number) => {
    return slabGet(n) === undefined;
  };

  wbg.__wbg_call_65af9f665ab6ade5 = function () {
    return tryStore((n: number, e: number, r: number) => {
      return slabAdd((slabGet(n) as Function).call(slabGet(e), slabGet(r)));
    }, arguments);
  };

  wbg.__wbg_buffer_34f5ec9f8a838ba0 = (n: number) => {
    return slabAdd((slabGet(n) as { buffer: ArrayBuffer }).buffer);
  };

  wbg.__wbg_new_cda198d9dbc6d7ea = (n: number) => {
    return slabAdd(new Uint8Array(slabGet(n) as ArrayBuffer));
  };

  wbg.__wbg_set_1a930cfcda1a8067 = (n: number, e: number, r: number) => {
    (slabGet(n) as Uint8Array).set(slabGet(e) as Uint8Array, r >>> 0);
  };

  wbg.__wbg_length_51f19f73d6d9eff3 = (n: number) => {
    return (slabGet(n) as { length: number }).length;
  };

  wbg.__wbg_newwithlength_66e5530e7079ea1b = (n: number) => {
    return slabAdd(new Uint8Array(n >>> 0));
  };

  wbg.__wbg_subarray_270ff8dd5582c1ac = (n: number, e: number, r: number) => {
    return slabAdd((slabGet(n) as Uint8Array).subarray(e >>> 0, r >>> 0));
  };

  wbg.__wbindgen_throw = (n: number, e: number) => {
    throw new Error(getStringFromWasm(n, e));
  };

  wbg.__wbindgen_memory = () => {
    return slabAdd(wasm.memory);
  };

  return { wbg };
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Load and instantiate the WASM binary from `wasmPath`.
 * Resolves once `wasm` exports are available.
 */
export async function loadWasm(wasmPath: string): Promise<void> {
  const bytes = readFileSync(wasmPath);
  const imports = buildImports();
  // Cast: the imports object is structurally correct but TS's WebAssembly.Imports
  // type is stricter than what wasm-bindgen actually needs.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await WebAssembly.instantiate(
    bytes as unknown as ArrayBuffer,
    imports as unknown as any,
  );
  wasm = result.instance.exports as unknown as WasmExports;
  // Reset cached views so they re-bind to the new memory buffer.
  cachedUint8 = new Uint8Array();
  cachedInt32 = new Int32Array();
}

/**
 * Initialise the WASM context (mirrors `exports.create_context`).
 * @param key    — from `/miniprogram/userKeyConfig` → `data.key`
 * @param stuempno — from `/miniprogram/accountinfo` → `data.stuempno`
 * @returns `true` on success (wasm returned non-zero)
 */
export function createContext(key: string, stuempno: string): boolean {
  const malloc = wasm.__wbindgen_malloc as (n: number) => number;
  const realloc = wasm.__wbindgen_realloc as (
    p: number,
    old: number,
    newSize: number,
  ) => number;

  const keyPtr = passStringToWasm(key, malloc, realloc);
  const keyLen = encodedLength;
  const stuPtr = passStringToWasm(stuempno, malloc, realloc);
  const stuLen = encodedLength;

  return (
    (wasm.create_context as (
      a: number,
      b: number,
      c: number,
      d: number,
    ) => number)(keyPtr, keyLen, stuPtr, stuLen) !== 0
  );
}

/**
 * Generate a QR code payload (mirrors `exports.generate_uniqrcode`).
 *
 * @param encrypted  — from `offlineUserKeyMeta`/`onlineUserKeyMeta`
 * @param privateKey — from `accountinfo` → `data.privateKey`
 * @param timestamp  — Unix seconds (server time or `Date.now()/1000 + offset`)
 * @returns Base64-ish string to be rendered as a QR code
 * @throws Error if the WASM function reports failure
 */
export function generateUniqrcode(
  encrypted: string,
  privateKey: string,
  timestamp: number,
): string {
  console.log(encrypted, timestamp);
  const malloc = wasm.__wbindgen_malloc as (n: number) => number;
  const realloc = wasm.__wbindgen_realloc as (
    p: number,
    old: number,
    newSize: number,
  ) => number;
  const addStack = wasm.__wbindgen_add_to_stack_pointer as (
    n: number,
  ) => number;

  // Declared outside `try` so `finally` can see them (mirrors `var s, y`).
  let outPtr = 0;
  let outLen = 0;

  try {
    const stackPtr = addStack(-16);
    const encPtr = passStringToWasm(encrypted, malloc, realloc);
    const encLen = encodedLength;
    const keyPtr = passStringToWasm(privateKey, malloc, realloc);
    const keyLen = encodedLength;

    (wasm.generate_uniqrcode as (
      sp: number,
      ep: number,
      el: number,
      kp: number,
      kl: number,
      ts: number,
    ) => void)(stackPtr, encPtr, encLen, keyPtr, keyLen, timestamp);

    const int32 = getInt32();
    outPtr = int32[(stackPtr / 4) + 0];
    outLen = int32[(stackPtr / 4) + 1];
    const errIdx = int32[(stackPtr / 4) + 2];
    const isErr = int32[(stackPtr / 4) + 3];

    if (isErr) {
      // On error: zero out ptr/len so finally frees nothing, then throw.
      outPtr = 0;
      outLen = 0;
      throw slabDrop(errIdx);
    }
    // Decode the string BEFORE finally frees the memory.
    return getStringFromWasm(outPtr, outLen);
  } finally {
    addStack(16);
    (wasm.__wbindgen_free as (p: number, l: number) => void)(outPtr, outLen);
  }
}
