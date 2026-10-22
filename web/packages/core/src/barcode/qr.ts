// QR Code, spec/docs/layout-rules.md §6: single-segment mode auto selection
// (numeric → alphanumeric → UTF-8 byte, no ECI), minimum version, standard mask penalty.
import QRCode from 'qrcode';
import { BarcodeError } from './linear';

export interface QrEncoding {
  data: string;
  version: number;
  mask: number;
  size: number;
  ecLevel: 'L' | 'M' | 'Q' | 'H';
  mode: 'numeric' | 'alphanumeric' | 'byte';
  /** Row-major modules, 1 = dark. */
  modules: Uint8Array;
}

export function qrMode(data: string): QrEncoding['mode'] {
  if (/^\d+$/.test(data)) return 'numeric';
  if (/^[0-9A-Z $%*+\-./:]+$/.test(data)) return 'alphanumeric';
  return 'byte';
}

export function encodeQr(data: string, ecLevel: QrEncoding['ecLevel'] = 'M'): QrEncoding {
  if (!data) throw new BarcodeError('二维码内容为空');
  const mode = qrMode(data);
  let qr: QRCode.QRCode | undefined;
  let best = Infinity;
  try {
    for (let k = 0; k < 8; k++) {
      const c = QRCode.create([{ data, mode } as QRCode.QRCodeSegment], { errorCorrectionLevel: ecLevel, maskPattern: k as QRCode.QRCodeMaskPattern });
      const pen = qrPenalty(c.modules.data, c.modules.size);
      if (pen < best) {
        best = pen;
        qr = c;
      }
    }
  } catch (e) {
    throw new BarcodeError(`二维码编码失败：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!qr) throw new BarcodeError('二维码编码失败');
  const size = qr.modules.size;
  const modules = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) modules[i] = qr.modules.data[i] ? 1 : 0;
  return { data, version: qr.version, mask: qr.maskPattern as number, size, ecLevel, mode, modules };
}

/** Mask penalty of a finished symbol (format info included), spec/docs/layout-rules.md §6. */
export function qrPenalty(d: ArrayLike<number | boolean>, n: number): number {
  let p = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let r = 0; r < n; r++) {
      let run = 0;
      let bits = 0;
      let prev = false;
      for (let c = 0; c < n; c++) {
        const v = !!(pass === 0 ? d[r * n + c] : d[c * n + r]);
        if (c > 0 && v === prev) run++;
        else {
          if (run >= 5) p += run - 2;
          run = 1;
        }
        prev = v;
        bits = ((bits << 1) & 0x7ff) | (v ? 1 : 0);
        if (c >= 10 && (bits === 0x5d0 || bits === 0x05d)) p += 40;
      }
      if (run >= 5) p += run - 2;
    }
  }
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const v = !!d[r * n + c];
      if (v) dark++;
      if (r < n - 1 && c < n - 1 && v === !!d[r * n + c + 1] && v === !!d[(r + 1) * n + c] && v === !!d[(r + 1) * n + c + 1]) p += 3;
    }
  }
  const total = n * n;
  return p + 10 * Math.floor(Math.abs(20 * dark - 10 * total) / total);
}
