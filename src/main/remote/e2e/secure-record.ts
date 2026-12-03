import { createCipheriv, createDecipheriv } from 'node:crypto'

export const AES_GCM_NONCE_LENGTH = 12
export const AES_GCM_TAG_LENGTH = 16
export const SECURE_RECORD_MAX_COUNTER = Number.MAX_SAFE_INTEGER

export class SecureRecordCipher {
  private counter = 0
  private closed = false

  constructor(private readonly key: Uint8Array) {
    if (key.length !== 32) throw new Error('Secure record key must be 32 bytes')
  }

  get nextCounter(): number {
    return this.counter
  }

  get isClosed(): boolean {
    return this.closed
  }

  seal(plaintext: Uint8Array, associatedData: Uint8Array = new Uint8Array()): Buffer {
    this.assertOpen()
    if (this.counter >= SECURE_RECORD_MAX_COUNTER)
      return this.fail('Secure record counter overflow')
    try {
      const nonce = nonceForCounter(this.counter)
      const cipher = createCipheriv('aes-256-gcm', this.key, nonce, {
        authTagLength: AES_GCM_TAG_LENGTH
      })
      if (associatedData.length) cipher.setAAD(associatedData)
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
      const record = Buffer.concat([ciphertext, cipher.getAuthTag()])
      this.counter++
      return record
    } catch (error) {
      this.closed = true
      throw error
    }
  }

  open(record: Uint8Array, associatedData: Uint8Array = new Uint8Array()): Buffer {
    this.assertOpen()
    if (this.counter >= SECURE_RECORD_MAX_COUNTER)
      return this.fail('Secure record counter overflow')
    if (record.length < AES_GCM_TAG_LENGTH)
      return this.fail('Secure record is shorter than its authentication tag')
    try {
      const nonce = nonceForCounter(this.counter)
      const ciphertext = record.subarray(0, record.length - AES_GCM_TAG_LENGTH)
      const tag = record.subarray(record.length - AES_GCM_TAG_LENGTH)
      const decipher = createDecipheriv('aes-256-gcm', this.key, nonce, {
        authTagLength: AES_GCM_TAG_LENGTH
      })
      if (associatedData.length) decipher.setAAD(associatedData)
      decipher.setAuthTag(tag)
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
      this.counter++
      return plaintext
    } catch {
      return this.fail('Secure record authentication failed')
    }
  }

  close(): void {
    this.closed = true
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Secure record channel is closed')
  }

  private fail(message: string): never {
    this.closed = true
    throw new Error(message)
  }
}

export function nonceForCounter(counter: number): Buffer {
  if (!Number.isSafeInteger(counter) || counter < 0 || counter >= SECURE_RECORD_MAX_COUNTER) {
    throw new Error('Secure record counter is invalid')
  }
  const nonce = Buffer.alloc(AES_GCM_NONCE_LENGTH)
  nonce.writeBigUInt64BE(BigInt(counter), 4)
  return nonce
}
