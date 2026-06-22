/**
 * HTTP client for the campus card service.
 *
 * Implements the `queryQrcodeNotify` polling endpoint, replicating
 * the original miniprogram's `$payRequestSync` behaviour:
 *   - POST JSON body
 *   - `sw-Authorization` header carries the token
 *   - `content-type: application/json; charset=utf-8`
 *
 * The base URL defaults to `https://vcard.ustc.edu.cn/openservice`.
 */

import type { QueryQrcodeNotifyResponse, NotifyResult } from "./types.js";

const DEFAULT_BASE_URL = "https://vcard.ustc.edu.cn/openservice";

/** Common request headers (with optional token). */
function buildHeaders(token?: string): Record<string, string> {
  return {
    "content-type": "application/json",
    charset: "utf-8",
    "sw-Authorization": token ?? "",
  };
}

/**
 * Poll the scan-result endpoint for a given QR code.
 *
 * Returns `null` when the response has no actionable data
 * (empty payload / non-zero retcode / network error), signalling
 * the caller to continue polling.
 *
 * Returns a `NotifyResult` when the server reports a terminal state
 * (`notifyStatus` is anything other than `"wip"` and the payload is
 * non-empty).
 *
 * Returns `{ notifyStatus: "wip", notifyContent, notifyType }` when
 * the server reports the code is being processed.
 */
export async function queryQrcodeNotify(
  qrcode: string,
  baseUrl: string = DEFAULT_BASE_URL,
  token?: string,
): Promise<NotifyResult | null> {
  const url = `${baseUrl}/miniprogram/queryQrcodeNotify`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify({ qrcode }),
    });
  } catch {
    // Network error — caller should retry.
    return null;
  }

  if (res.status !== 200) return null;

  const body = (await res.json()) as QueryQrcodeNotifyResponse;

  if (String(body.retcode) !== "0") return null;

  const data = body.data?.data;
  if (!data || typeof data !== "object" || JSON.stringify(data) === "{}") {
    return null;
  }

  return {
    notifyStatus: data.notifyStatus ?? "",
    notifyContent: data.notifyContent ?? "",
    notifyType: data.notifyType ?? "",
  };
}
