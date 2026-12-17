import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  containsArchitecture,
  listDesktopNativeBinaries,
  readBundleArchitectures,
  readIdentityFields,
  readMachOArchitectures,
  signDesktopNativeBinaries,
  verifyDesktopNativeSignatures
} from '../../scripts/desktop-native-mac-sign.mjs'

const MH_MAGIC_64 = 0xfeedfacf
const CPU_X64 = 0x01000007
const CPU_ARM64 = 0x0100000c
const temporary: string[] = []

afterEach(() => {
  while (temporary.length) rmSync(temporary.pop() as string, { recursive: true, force: true })
})

function thinHeader(cputype: number): Buffer {
  const bytes = Buffer.alloc(64)
  bytes.writeUInt32LE(MH_MAGIC_64, 0)
  bytes.writeUInt32LE(cputype, 4)
  return bytes
}

function fatHeader(arches: number[]): Buffer {
  const bytes = Buffer.alloc(8 + arches.length * 20)
  bytes.writeUInt32BE(0xcafebabe, 0)
  bytes.writeUInt32BE(arches.length, 4)
  arches.forEach((cputype, index) => bytes.writeUInt32BE(cputype, 8 + index * 20))
  return bytes
}

async function fakeBundle(
  arch: 'arm64' | 'x64',
  options: { omitHelper?: boolean; helperArch?: 'arm64' | 'x64' } = {}
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ola-desktop-native-sign-'))
  temporary.push(root)
  const appPath = join(root, 'Ola.app')
  const appCpu = arch === 'arm64' ? CPU_ARM64 : CPU_X64
  const helperCpu = (options.helperArch ?? arch) === 'arm64' ? CPU_ARM64 : CPU_X64
  const macosDir = join(appPath, 'Contents', 'MacOS')
  mkdirSync(macosDir, { recursive: true })
  writeFileSync(join(macosDir, 'Ola'), thinHeader(appCpu))
  if (!options.omitHelper) {
    const helpersDir = join(appPath, 'Contents', 'Helpers')
    mkdirSync(helpersDir, { recursive: true })
    writeFileSync(join(helpersDir, 'ola-desktop-helper'), thinHeader(helperCpu))
  }
  return appPath
}

describe('desktop-native-mac-sign Mach-O architecture reading', () => {
  it('reads little-endian thin headers for arm64 and x64', () => {
    expect(readMachOArchitectures(thinHeader(CPU_ARM64))).toEqual(['arm64'])
    expect(readMachOArchitectures(thinHeader(CPU_X64))).toEqual(['x64'])
  })

  it('reads every slice of a fat binary', () => {
    expect(readMachOArchitectures(fatHeader([CPU_ARM64, CPU_X64]))).toEqual(['arm64', 'x64'])
    expect(containsArchitecture(fatHeader([CPU_ARM64, CPU_X64]), 'arm64')).toBe(true)
    expect(containsArchitecture(fatHeader([CPU_ARM64, CPU_X64]), 'x64')).toBe(true)
  })

  it('rejects non-Mach-O, unsupported cpu types, and truncated headers', () => {
    const script = Buffer.alloc(64)
    script.write('#!/bin/sh')
    expect(() => readMachOArchitectures(script)).toThrow(/unknown magic/)
    expect(() => readMachOArchitectures(thinHeader(0x00000007))).toThrow(/unsupported Mach-O/)
    expect(() => readMachOArchitectures(Buffer.alloc(2))).toThrow(/shorter than a header/)

    const truncatedFat = Buffer.alloc(16)
    truncatedFat.writeUInt32BE(0xcafebabe, 0)
    truncatedFat.writeUInt32BE(4, 4)
    expect(() => readMachOArchitectures(truncatedFat)).toThrow(/truncated fat/)
  })
})

describe('desktop-native-mac-sign codesign identity parsing', () => {
  it('distinguishes ad-hoc signatures from Developer ID signatures', () => {
    expect(
      readIdentityFields(
        'CodeDirectory v=20400 size=98\nSignature=adhoc\nTeamIdentifier=not set',
        'ola-desktop-helper'
      )
    ).toEqual({ adhoc: true, teamIdentifier: 'not set', authority: null })

    const real = readIdentityFields(
      'Identifier=com.ola.app\nAuthority=Developer ID Application: Ola (TEAM123)\nTeamIdentifier=TEAM123',
      'ola-desktop-helper'
    )
    expect(real).toEqual({
      adhoc: false,
      teamIdentifier: 'TEAM123',
      authority: 'Developer ID Application: Ola (TEAM123)'
    })
  })

  it('throws when no signature record is reported', () => {
    expect(() => readIdentityFields('CdInfo=0\nResourceDirectory=', '/x')).toThrow(/is not signed/)
  })
})

describe('ola-desktop-helper bundle signing and verification rules', () => {
  it('requires Contents/Helpers/ola-desktop-helper on darwin-arm64 and allows omitting it on darwin-x64', async () => {
    const arm64App = await fakeBundle('arm64')
    expect(await readBundleArchitectures({ appPath: arm64App, executable: 'Ola' })).toEqual([
      'arm64'
    ])
    const listedArm = await listDesktopNativeBinaries({ appPath: arm64App, executable: 'Ola' })
    expect(listedArm.architecture).toBe('arm64')
    expect(listedArm.files).toEqual([join(arm64App, 'Contents', 'Helpers', 'ola-desktop-helper')])

    const missingArm = await fakeBundle('arm64', { omitHelper: true })
    await expect(
      listDesktopNativeBinaries({ appPath: missingArm, executable: 'Ola' })
    ).rejects.toThrow(/missing from the bundle/)

    const x64App = await fakeBundle('x64', { omitHelper: true })
    const listedX64 = await listDesktopNativeBinaries({ appPath: x64App, executable: 'Ola' })
    expect(listedX64).toEqual({ files: [], architecture: 'x64' })
  })

  it('signs helper with hardened runtime for Developer ID and --timestamp=none for ad-hoc', async () => {
    const arm64App = await fakeBundle('arm64')
    const calls: string[][] = []
    const stub = async (args: string[]): Promise<string> => {
      calls.push(args)
      return ''
    }

    await signDesktopNativeBinaries({
      appPath: arm64App,
      executable: 'Ola',
      identity: 'Developer ID Application: Ola (TEAM123)',
      codesign: stub
    })
    expect(calls[0]).toEqual([
      '--force',
      '--sign',
      'Developer ID Application: Ola (TEAM123)',
      '--timestamp',
      '--options',
      'runtime',
      join(arm64App, 'Contents', 'Helpers', 'ola-desktop-helper')
    ])

    await signDesktopNativeBinaries({
      appPath: arm64App,
      executable: 'Ola',
      identity: '-',
      codesign: stub
    })
    expect(calls[1]).toEqual([
      '--force',
      '--sign',
      '-',
      '--timestamp=none',
      join(arm64App, 'Contents', 'Helpers', 'ola-desktop-helper')
    ])
  })

  it('rejects helper architecture mismatch during signing and verification', async () => {
    const mismatched = await fakeBundle('arm64', { helperArch: 'x64' })
    await expect(
      signDesktopNativeBinaries({
        appPath: mismatched,
        executable: 'Ola',
        codesign: async () => ''
      })
    ).rejects.toThrow(/is not an arm64 Mach-O/)

    await expect(
      verifyDesktopNativeSignatures({
        appPath: mismatched,
        executable: 'Ola',
        requireSignature: false,
        codesign: async () => ''
      })
    ).rejects.toThrow(/is not an arm64 Mach-O/)
  })

  it('verifies Developer ID team match and rejects ad-hoc or mismatched team signatures', async () => {
    const arm64App = await fakeBundle('arm64')
    const helperPath = join(arm64App, 'Contents', 'Helpers', 'ola-desktop-helper')

    // Matching Developer ID team succeeds
    const verified = await verifyDesktopNativeSignatures({
      appPath: arm64App,
      executable: 'Ola',
      requireSignature: true,
      codesign: async () =>
        'Authority=Developer ID Application: Ola (TEAM123)\nTeamIdentifier=TEAM123'
    })
    expect(verified).toEqual([helperPath])

    // Ad-hoc helper is rejected on release verification
    await expect(
      verifyDesktopNativeSignatures({
        appPath: arm64App,
        executable: 'Ola',
        requireSignature: true,
        codesign: async (args) =>
          args[1] === helperPath
            ? 'CodeDirectory v=20400 size=98\nSignature=adhoc\nTeamIdentifier=not set'
            : 'Authority=Developer ID Application: Ola (TEAM123)\nTeamIdentifier=TEAM123'
      })
    ).rejects.toThrow(/only ad-hoc signed/)

    // Team mismatch is rejected
    await expect(
      verifyDesktopNativeSignatures({
        appPath: arm64App,
        executable: 'Ola',
        requireSignature: true,
        codesign: async (args) =>
          args[1] === helperPath
            ? 'Authority=Developer ID Application: Other (OTHER99)\nTeamIdentifier=OTHER99'
            : 'Authority=Developer ID Application: Ola (TEAM123)\nTeamIdentifier=TEAM123'
      })
    ).rejects.toThrow(/signed by team OTHER99, but the app is TEAM123/)
  })
})
