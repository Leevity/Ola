import { Transform, type Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

export function sanitizeNdjson(input: Readable, log: (line: string) => void): Readable {
  let pending = ''
  const decoder = new StringDecoder('utf8')
  const sanitizer = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      pending += decoder.write(chunk)
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      const valid = lines.filter((line) => {
        const trimmed = line.trim()
        if (!trimmed) return false
        try {
          const value: unknown = JSON.parse(trimmed)
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('not a JSON-RPC object')
          }
          return true
        } catch {
          log(trimmed.slice(0, 500))
          return false
        }
      })
      callback(null, valid.length ? Buffer.from(`${valid.join('\n')}\n`) : undefined)
    },
    flush(callback) {
      pending += decoder.end()
      if (pending.trim()) {
        try {
          const value: unknown = JSON.parse(pending)
          if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new Error('invalid')
          this.push(`${pending}\n`)
        } catch {
          log(pending.slice(0, 500))
        }
      }
      callback()
    }
  })
  input.pipe(sanitizer)
  return sanitizer
}
