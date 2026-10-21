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
  let qr: QRCode.QRCode;
  try {
    qr = QRCode.create([{ data, mode } as QRCode.QRCodeSegment], { errorCorrectionLevel: ecLevel });
  } catch (e) {
    throw new BarcodeError(`二维码编码失败：${e instanceof Error ? e.message : String(e)}`);
  }
  const size = qr.modules.size;
  const modules = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) modules[i] = qr.modules.data[i] ? 1 : 0;
  return { data, version: qr.version, mask: qr.maskPattern as number, size, ecLevel, mode, modules };
}
