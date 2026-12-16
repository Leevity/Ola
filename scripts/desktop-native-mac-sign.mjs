/**
 * Bundled-binary signing and containment rules for Ola's built-in `ola-desktop-helper`.
 *
 * On macOS Apple Silicon (`darwin-arm64`), `ola-desktop-helper` ships under
 * `Contents/Helpers/ola-desktop-helper` and must be signed with the same Developer ID
 * (or ad-hoc in unsigned local builds) and match the bundle's Mach-O architecture.
 * On `darwin-x64` (unsupported tier), no helper binary is expected.
 */
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export async function codesignRunner(args) {
  try {
    const { stdout, stderr } = await execFileAsync('codesign', args, {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024
    })
    return `${stdout}${stderr}`
  } catch (error) {
    const detail =
      error instanceof Error
        ? `${error.message}\n${error.stdout ?? ''}${error.stderr ?? ''}`
        : String(error)
    throw new Error(`codesign ${args.join(' ')} failed: ${detail}`)
  }
}

const CPU64_X86 = 0x01000007
const CPU64_ARM = 0x0100000c
const THIN_64_LE = 0xcffaedfe
const THIN_64_BE = 0xfeedfacf
const THIN_32_LE = 0xcefaedfe
const THIN_32_BE = 0xfeedface
const FAT_32 = 0xcafebabe
const FAT_64 = 0xcafebabf
const FAT_32_SWAPPED = 0xbebafeca
const FAT_64_SWAPPED = 0xbfabefac

export function readMachOArchitectures(bytes) {
  if (bytes.length < 8) throw new Error('not a Mach-O: shorter than a header')
  const magic = bytes.readUInt32BE(0)
  if (
    magic === FAT_32 ||
    magic === FAT_32_SWAPPED ||
    magic === FAT_64 ||
    magic === FAT_64_SWAPPED
  ) {
    const littleEndian = magic === FAT_32_SWAPPED || magic === FAT_64_SWAPPED
    const is64 = magic === FAT_64 || magic === FAT_64_SWAPPED
    const count = readUint(bytes, 4, littleEndian)
    const entrySize = is64 ? 32 : 20
    if (count < 1 || bytes.length < 8 + count * entrySize) {
      throw new Error('not a Mach-O: truncated fat architecture table')
    }
    const architectures = []
    for (let index = 0; index < count; index += 1) {
      architectures.push(architectureName(readUint(bytes, 8 + index * entrySize, littleEndian)))
    }
    return [...new Set(architectures)]
  }
  const littleEndian = magic === THIN_64_LE || magic === THIN_32_LE
  if (!littleEndian && magic !== THIN_64_BE && magic !== THIN_32_BE) {
    throw new Error(`not a Mach-O: unknown magic 0x${magic.toString(16)}`)
  }
  return [architectureName(readUint(bytes, 4, littleEndian))]
}

function readUint(bytes, offset, littleEndian) {
  if (bytes.length < offset + 4) throw new Error('not a Mach-O: truncated header')
  return littleEndian ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset)
}

function architectureName(cputype) {
  if (cputype === CPU64_ARM) return 'arm64'
  if (cputype === CPU64_X86) return 'x64'
  throw new Error(`unsupported Mach-O cpu type 0x${cputype.toString(16)}`)
}

export function containsArchitecture(bytes, architecture) {
  return readMachOArchitectures(bytes).includes(architecture)
}

export async function readBundleArchitectures({ appPath, executable }) {
  const file = join(appPath, 'Contents', 'MacOS', executable)
  let bytes
  try {
    bytes = await readFile(file)
  } catch {
    throw new Error(`macOS app executable is missing from the bundle: ${file}`)
  }
  return readMachOArchitectures(bytes)
}

export async function listDesktopNativeBinaries({ appPath, executable }) {
  const architectures = await readBundleArchitectures({ appPath, executable })
  if (architectures.length !== 1) {
    throw new Error(
      `only single-architecture macOS bundles are supported; this app is ${architectures.join(', ')}`
    )
  }
  const architecture = architectures[0]
  const helperPath = join(appPath, 'Contents', 'Helpers', 'ola-desktop-helper')
  // darwin-x64 is unsupported tier; helper is only required on darwin-arm64.
  if (architecture !== 'arm64') {
    return { files: existsSync(helperPath) ? [helperPath] : [], architecture }
  }
  if (!existsSync(helperPath)) {
    throw new Error(
      `ola-desktop-helper binary ${helperPath} is missing from the bundle; run npm run build:desktop-native before packaging`
    )
  }
  return { files: [helperPath], architecture }
}

export async function signDesktopNativeBinaries({
  appPath,
  executable,
  identity = '-',
  codesign = codesignRunner
}) {
  const { files, architecture } = await listDesktopNativeBinaries({ appPath, executable })
  const options = identity === '-' ? ['--timestamp=none'] : ['--timestamp', '--options', 'runtime']
  for (const file of files) {
    const bytes = await readFile(file)
    if (!containsArchitecture(bytes, architecture)) {
      throw new Error(
        `ola-desktop-helper binary ${file} is not an ${architecture} Mach-O; found ${readMachOArchitectures(bytes).join(', ')}`
      )
    }
    await codesign(['--force', '--sign', identity, ...options, file])
  }
  return files
}

export async function verifyDesktopNativeSignatures({
  appPath,
  executable,
  requireSignature = true,
  codesign = codesignRunner
}) {
  const { files, architecture } = await listDesktopNativeBinaries({ appPath, executable })
  const appIdentity = requireSignature
    ? readIdentityFields(
        await codesign(['-dvvv', join(appPath, 'Contents', 'MacOS', executable)]),
        appPath
      )
    : null
  for (const file of files) {
    const bytes = await readFile(file)
    if (!containsArchitecture(bytes, architecture)) {
      throw new Error(
        `ola-desktop-helper binary ${file} is not an ${architecture} Mach-O; found ${readMachOArchitectures(bytes).join(', ')}`
      )
    }
    if (!requireSignature) continue
    const identity = readIdentityFields(await codesign(['-dvvv', file]), file)
    if (identity.adhoc) {
      throw new Error(
        `ola-desktop-helper binary ${file} is only ad-hoc signed; a release must sign it with the Developer ID that signed ${appPath}`
      )
    }
    if (appIdentity && identity.teamIdentifier !== appIdentity.teamIdentifier) {
      throw new Error(
        `ola-desktop-helper binary ${file} is signed by team ${identity.teamIdentifier || 'none'}, but the app is ${appIdentity.teamIdentifier}`
      )
    }
  }
  return files
}

export function readIdentityFields(detail, target) {
  const fields = new Map()
  for (const line of detail.split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator > 0) {
      fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
    }
  }
  const teamIdentifier = fields.get('TeamIdentifier') ?? ''
  if (
    fields.get('Signature') === 'adhoc' ||
    (!fields.get('Authority') && fields.get('CodeDirectory'))
  ) {
    return { adhoc: true, teamIdentifier, authority: null }
  }
  const authority = fields.get('Authority')
  if (!authority) throw new Error(`${target} is not signed: codesign reported no Authority`)
  return { adhoc: false, teamIdentifier, authority }
}
