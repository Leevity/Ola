import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { sanitizeNdjson } from '../../src/main/acp/ndjson-sanitizer'

describe('ACP NDJSON sanitizer', () => {
  it('drops diagnostic lines and reassembles JSON split across chunks', async () => {
    const source = new PassThrough()
    const dropped: string[] = []
    const output = sanitizeNdjson(source, (line) => dropped.push(line))
    const collected: Buffer[] = []
    output.on('data', (chunk: Buffer) => collected.push(chunk))
    const finished = new Promise<void>((resolve, reject) => {
      output.once('end', resolve)
      output.once('error', reject)
    })
    source.write('debug boot\n{"jsonrpc":"2.0","id":1,')
    source.end('"method":"initialize"}\n')
    await finished
    expect(Buffer.concat(collected).toString()).toBe(
      '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n'
    )
    expect(dropped).toEqual(['debug boot'])
  })

  it('preserves UTF-8 characters split across process output chunks', async () => {
    const source = new PassThrough()
    const output = sanitizeNdjson(source, () => undefined)
    const collected: Buffer[] = []
    output.on('data', (chunk: Buffer) => collected.push(chunk))
    const finished = new Promise<void>((resolve, reject) => {
      output.once('end', resolve)
      output.once('error', reject)
    })
    const frame = Buffer.from('{"jsonrpc":"2.0","method":"update","params":{"text":"你好"}}\n')
    const characterOffset = frame.indexOf(Buffer.from('你'))
    source.write(frame.subarray(0, characterOffset + 1))
    source.end(frame.subarray(characterOffset + 1))
    await finished

    expect(Buffer.concat(collected)).toEqual(frame)
  })
})
