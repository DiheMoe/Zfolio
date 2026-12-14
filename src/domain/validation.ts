export const MAX_QR_URL_BYTES = 2048

export function validateQrUrl(value: string): string | null {
  try {
    new URL(value)
  } catch {
    return 'qrcode 必须是合法 URL'
  }
  if (value.length > MAX_QR_URL_BYTES || Buffer.byteLength(value, 'utf8') > MAX_QR_URL_BYTES) {
    return `qrcode URL 的 UTF-8 字节长度不能超过 ${MAX_QR_URL_BYTES}`
  }
  return null
}
