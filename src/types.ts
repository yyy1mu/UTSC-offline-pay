/**
 * Type definitions for the offline QR code generator.
 *
 * These types mirror the data structures used by the original WeChat
 * miniprogram (`pages/codefd/offline.js`) and the server endpoints
 * (`/miniprogram/userKeyConfig`, `/miniprogram/offlineUserKeyMeta`,
 *  `/miniprogram/onlineUserKeyMeta`, `/miniprogram/queryQrcodeNotify`).
 */

/** Parameters required to initialise the WASM context and roll codes. */
export interface OfflineParams {
  /** Path to the `unicore_wasm_bg.wasm` binary on disk. */
  wasmPath: string;
  /**
   * RSA private key material (PEM or base64) obtained from
   * `POST /miniprogram/accountinfo` → `data.privateKey`.
   * Passed to `generate_uniqrcode` as the second argument.
   */
  privateKey: string;
  /**
   * Student/employee number obtained from
   * `POST /miniprogram/accountinfo` → `data.stuempno`.
   * Passed to `create_context` as the second argument (identity binding).
   */
  stuempno: string;
  /**
   * WASM context initialisation key obtained from
   * `POST /miniprogram/userKeyConfig` → `data.key`.
   * Passed to `create_context` as the first argument.
   */
  key: string;
  /**
   * Client/server clock skew in seconds obtained from
   * `POST /miniprogram/userKeyConfig` → `data.offset`.
   * Added to `Date.now()/1000` when computing the TOTP counter offline.
   */
  offset: number;
  /**
   * Encrypted TOTP seed envelope obtained from
   * `POST /miniprogram/offlineUserKeyMeta` → `data.encrypted`.
   * Passed to `generate_uniqrcode` as the first argument.
   */
  encrypted: string;
}

/** Optional parameters for the polling loop and output. */
export interface OptionalParams {
  /**
   * Bearer-like token used by the `sw-Authorization` header.
   * Required only when `poll` is true (for `queryQrcodeNotify`).
   */
  token?: string;
  /**
   * Base URL of the campus card service.
   * Defaults to `https://vcard.ustc.edu.cn/openservice`.
   */
  baseUrl?: string;
  /**
   * Output path for the rendered PNG file.
   * Defaults to `./qr.png`.
   */
  output?: string;
  /**
   * Width/height of the rendered QR code in pixels.
   * Defaults to 230 (matches the miniprogram `config.width`).
   */
  width?: number;
  /** Enable the 30-second rolling code loop. Default: false. */
  loop?: boolean;
  /**
   * Enable the 1.5-second `queryQrcodeNotify` polling loop.
   * Requires `token`. Default: false.
   */
  poll?: boolean;
}

/** Combined CLI arguments. */
export interface CliArgs extends OfflineParams, OptionalParams {}

/** Cached configuration persisted across code rolls (mirrors `storage.offlineConfigs`). */
export interface OfflineConfigs {
  retcode: number;
  key: string;
  offset: number;
  encrypted: string;
  retmsg?: string;
  /** YYYYMMDD expiry date (only present in the original client). */
  expired?: number;
}

/** Response envelope for `queryQrcodeNotify`. */
export interface QueryQrcodeNotifyResponse {
  retcode: string | number;
  data: {
    data: {
      notifyStatus?: "wip" | "done" | string;
      notifyContent?: string;
      notifyType?: string;
    } | null | "";
  };
}

/** Normalised notify payload extracted from the response. */
export interface NotifyResult {
  notifyStatus: string;
  notifyContent: string;
  notifyType: string;
}
