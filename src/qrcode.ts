/**
 * QR code rendering — outputs a PNG file from a text payload.
 *
 * Replaces the miniprogram's `utils/qrcode.min.js` + `wx.createCanvasContext`
 * rendering path with the npm `qrcode` package which works in Bun.
 */

import QRCode from "qrcode";

export interface RenderOptions {
  /** Output file path. */
  output: string;
  /** Pixel width/height (default 230, matches miniprogram `config.width`). */
  width?: number;
  /** Foreground colour (default `#333333`). */
  foreground?: string;
}

/**
 * Render `text` as a QR code PNG and write to `opts.output`.
 * Resolves with the output path on success.
 */
export async function renderQrCode(
  text: string,
  opts: RenderOptions,
): Promise<string> {
  const width = opts.width ?? 230;
  const foreground = opts.foreground ?? "#333333";

  await QRCode.toFile(opts.output, text, {
    width,
    margin: 1,
    color: {
      dark: foreground,
      light: "#ffffff",
    },
    errorCorrectionLevel: "M",
  });

  return opts.output;
}
