import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Write a 24-bit uncompressed Windows BMP image (bottom-up BGR pixel order).
 */
function encodeBmp24(width, height, pixelAt) {
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const pixelDataSize = rowSize * height
  const fileSize = 54 + pixelDataSize
  const buf = Buffer.alloc(fileSize)

  // BITMAPFILEHEADER (14 bytes)
  buf.write('BM', 0, 'ascii')
  buf.writeUInt32LE(fileSize, 2)
  buf.writeUInt32LE(54, 10)

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(40, 14)
  buf.writeInt32LE(width, 18)
  buf.writeInt32LE(height, 22)
  buf.writeUInt16LE(1, 26)
  buf.writeUInt16LE(24, 28)
  buf.writeUInt32LE(0, 30)
  buf.writeUInt32LE(pixelDataSize, 34)
  buf.writeInt32LE(2835, 38)
  buf.writeInt32LE(2835, 42)

  for (let y = 0; y < height; y++) {
    const bmpRow = height - 1 - y
    const rowOffset = 54 + bmpRow * rowSize
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelAt(x, y)
      const off = rowOffset + x * 3
      buf[off] = Math.max(0, Math.min(255, Math.round(b)))
      buf[off + 1] = Math.max(0, Math.min(255, Math.round(g)))
      buf[off + 2] = Math.max(0, Math.min(255, Math.round(r)))
    }
  }
  return buf
}

function mix(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t))
}

function drawSidebar(width, height, uninstaller) {
  return encodeBmp24(width, height, (x, y) => {
    const nx = x / width
    const ny = y / height
    let r = mix(15, 28, ny * 0.8 + nx * 0.2)
    let g = mix(20, 26, ny * 0.7 + nx * 0.3)
    let b = mix(38, 68, ny * 0.85 + nx * 0.15)

    const dx1 = (x - width * 0.25) / 85
    const dy1 = (y - height * 0.22) / 85
    const glow1 = Math.exp(-(dx1 * dx1 + dy1 * dy1))
    if (uninstaller) {
      r = mix(r, 99, glow1 * 0.45)
      g = mix(g, 102, glow1 * 0.45)
      b = mix(b, 241, glow1 * 0.55)
    } else {
      r = mix(r, 124, glow1 * 0.65)
      g = mix(g, 58, glow1 * 0.5)
      b = mix(b, 237, glow1 * 0.75)
    }

    const dx2 = (x - width * 0.8) / 95
    const dy2 = (y - height * 0.78) / 95
    const glow2 = Math.exp(-(dx2 * dx2 + dy2 * dy2))
    r = mix(r, 56, glow2 * 0.35)
    g = mix(g, 189, glow2 * 0.35)
    b = mix(b, 248, glow2 * 0.45)

    const cx = width * 0.5
    const cy = height * 0.28
    const dist = Math.hypot(x - cx, y - cy)
    if (Math.abs(dist - 24) < 1.8) {
      const ringAlpha = 1 - Math.abs(dist - 24) / 1.8
      r = mix(r, 224, ringAlpha * 0.85)
      g = mix(g, 231, ringAlpha * 0.85)
      b = mix(b, 255, ringAlpha * 0.95)
    } else if (dist < 10) {
      const coreAlpha = 1 - dist / 10
      r = mix(r, 167, coreAlpha * 0.7)
      g = mix(g, 139, coreAlpha * 0.7)
      b = mix(b, 250, coreAlpha * 0.9)
    }

    if (x === width - 1) {
      return [48, 54, 82]
    }
    return [r, g, b]
  })
}

function drawHeader(width, height) {
  return encodeBmp24(width, height, (x, y) => {
    const nx = x / width
    const ny = y / height
    let r = mix(248, 238, nx)
    let g = mix(249, 242, nx)
    let b = mix(253, 255, ny * 0.5 + nx * 0.5)

    const dx = (x - width * 0.85) / 48
    const dy = (y - height * 0.5) / 36
    const glow = Math.exp(-(dx * dx + dy * dy))
    r = mix(r, 139, glow * 0.16)
    g = mix(g, 92, glow * 0.12)
    b = mix(b, 246, glow * 0.22)

    if (y === height - 1) {
      return [226, 232, 240]
    }
    return [r, g, b]
  })
}

await mkdir('build', { recursive: true })
await writeFile(join('build', 'installer-sidebar.bmp'), drawSidebar(164, 314, false))
await writeFile(join('build', 'uninstaller-sidebar.bmp'), drawSidebar(164, 314, true))
await writeFile(join('build', 'installer-header.bmp'), drawHeader(150, 57))
console.log('Generated NSIS BMP assets in build/')
