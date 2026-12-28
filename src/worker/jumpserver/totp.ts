import { createHmac } from 'node:crypto'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export const TOTP_STEP_SECONDS = 30

function decodeBase32(seed: string): Buffer {
  const bytes: number[] = []
  let bits = 0
  let value = 0
  for (const char of seed.toUpperCase().replace(/[\s=-]+/g, '')) {
    const index = ALPHABET.indexOf(char)
    if (index === -1) {
      throw new Error('The OTP seed is not valid: it has only the letters A-Z and the digits 2-7.')
    }
    value = ((value << 5) | index) & 0xfff
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >> bits) & 0xff)
    }
  }
  return Buffer.from(bytes)
}

/** The 6-digit code an authenticator app shows at `now` (RFC 6238, SHA-1). */
export function totp(seed: string, now: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / TOTP_STEP_SECONDS)))
  const hash = createHmac('sha1', decodeBase32(seed)).update(counter).digest()
  const offset = hash.readUInt8(hash.length - 1) & 0x0f
  const code = (hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return String(code).padStart(6, '0')
}
