import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// A single notary request can stall on Apple's side for hours. `notarytool --wait`
// therefore gets an explicit --timeout, and a fresh submission is made on each
// retry: Apple's own support guidance is that a parallel resubmission often clears
// a request stuck in "In Progress". Every attempt is bounded, and the whole loop
// is bounded too, so a bad day at Apple fails the release in minutes, not hours.
const NOTARIZE_TIMEOUT = process.env.OLA_NOTARIZE_TIMEOUT || '20m'
const MAX_ATTEMPTS = Number(process.env.OLA_NOTARIZE_ATTEMPTS || '3')
const RETRY_DELAY_MS = Number(process.env.OLA_NOTARIZE_RETRY_DELAY_MS || '15000')

const appPathArg = process.argv[2]
if (!appPathArg) {
  throw new Error('Usage: node scripts/notarize-mac-release.mjs <signed .app path>')
}
const appPath = resolve(appPathArg)
if (!appPath.endsWith('.app')) {
  throw new Error(`Notarization target must be a .app bundle: ${appPath}`)
}
if (!(await stat(appPath)).isDirectory()) {
  throw new Error(`Notarization target is not a directory: ${appPath}`)
}

if (!Number.isInteger(MAX_ATTEMPTS) || MAX_ATTEMPTS < 1) {
  throw new Error(`OLA_NOTARIZE_ATTEMPTS must be a positive integer: ${MAX_ATTEMPTS}`)
}
if (!Number.isFinite(RETRY_DELAY_MS) || RETRY_DELAY_MS < 0) {
  throw new Error(`OLA_NOTARIZE_RETRY_DELAY_MS must be a non-negative number: ${RETRY_DELAY_MS}`)
}
if (!/^\d+[smh]$/.test(NOTARIZE_TIMEOUT)) {
  throw new Error(`OLA_NOTARIZE_TIMEOUT must look like 20m or 900s: ${NOTARIZE_TIMEOUT}`)
}

const appleId = process.env.APPLE_ID || ''
const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD || ''
const teamId = process.env.APPLE_TEAM_ID || ''
const apiKey = process.env.APPLE_API_KEY || ''
const apiKeyId = process.env.APPLE_API_KEY_ID || ''
const apiIssuer = process.env.APPLE_API_ISSUER || ''
const keychainProfile = process.env.APPLE_KEYCHAIN_PROFILE || ''
const keychain = process.env.APPLE_KEYCHAIN || ''

function authorizationArgs() {
  if (apiKey || apiKeyId || apiIssuer) {
    if (!apiKey || !apiKeyId || !apiIssuer) {
      throw new Error('APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER must all be set')
    }
    return ['--key', apiKey, '--key-id', apiKeyId, '--issuer', apiIssuer]
  }
  if (appleId || appleIdPassword || teamId) {
    if (!appleId || !appleIdPassword || !teamId) {
      throw new Error('APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID must all be set')
    }
    return ['--apple-id', appleId, '--password', appleIdPassword, '--team-id', teamId]
  }
  if (keychainProfile) {
    return keychain
      ? ['--keychain', keychain, '--keychain-profile', keychainProfile]
      : ['--keychain-profile', keychainProfile]
  }
  throw new Error(
    'Notarization credentials missing: set APPLE_API_KEY trio, APPLE_ID trio, or APPLE_KEYCHAIN_PROFILE'
  )
}

// notarytool prints the submission id on stdout even when a wait times out. Keeping
// it in-ci makes a stuck request traceable in `notarytool history` / Apple forums.
function submissionIdFrom(output) {
  const match =
    output.match(/\bid:\s*([0-9a-f-]{36})/i) ?? output.match(/"id"\s*:\s*"([0-9a-f-]{36})"/i)
  return match ? match[1] : undefined
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

// execFile error messages embed the full argv, which includes credentials. Never
// print them verbatim: redact every secret value before logging or rethrowing.
const secrets = [appleIdPassword, apiKey, apiKeyId, apiIssuer, appleId, teamId, keychainProfile]
function redact(text) {
  let result = text
  for (const secret of secrets) {
    if (secret) result = result.split(secret).join('***')
  }
  return result
}

const authArgs = authorizationArgs()
const stagingDir = await mkdtemp(join(tmpdir(), 'ola-notarize-'))
try {
  const zipPath = join(stagingDir, `${basename(appPath)}.zip`)
  await execFileAsync(
    'ditto',
    ['-c', '-k', '--sequesterRsrc', '--keepParent', basename(appPath), zipPath],
    { cwd: dirname(appPath), maxBuffer: 10 * 1024 * 1024 }
  )

  let lastError
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const started = Date.now()
    console.log(
      `Notarization attempt ${attempt}/${MAX_ATTEMPTS} for ${basename(appPath)} ` +
        `(wait timeout ${NOTARIZE_TIMEOUT})`
    )
    try {
      const { stdout, stderr } = await execFileAsync(
        'xcrun',
        [
          'notarytool',
          'submit',
          zipPath,
          ...authArgs,
          '--wait',
          '--timeout',
          NOTARIZE_TIMEOUT,
          '--output-format',
          'json'
        ],
        { maxBuffer: 20 * 1024 * 1024 }
      )
      const submissionId = submissionIdFrom(`${stdout}\n${stderr}`)
      console.log(
        `Notarization accepted${submissionId ? ` (submission ${submissionId})` : ''} ` +
          `in ${Math.round((Date.now() - started) / 1000)}s`
      )
      await execFileAsync('xcrun', ['stapler', 'staple', appPath], {
        maxBuffer: 10 * 1024 * 1024
      })
      await execFileAsync('xcrun', ['stapler', 'validate', appPath], {
        maxBuffer: 10 * 1024 * 1024
      })
      console.log('Notarization ticket stapled and validated')
      lastError = undefined
      break
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const output = `${error?.stdout ?? ''}\n${error?.stderr ?? ''}`
      const submissionId = submissionIdFrom(output)
      lastError = error
      console.error(
        `Notarization attempt ${attempt}/${MAX_ATTEMPTS} failed` +
          `${submissionId ? ` (submission ${submissionId})` : ''}: ${redact(detail).trim()}`
      )
      if (attempt < MAX_ATTEMPTS && RETRY_DELAY_MS > 0) await delay(RETRY_DELAY_MS)
    }
  }

  if (lastError) {
    const detail = lastError instanceof Error ? lastError.message : String(lastError)
    throw new Error(
      `macOS notarization failed after ${MAX_ATTEMPTS} bounded attempt(s): ${redact(detail).trim()}`
    )
  }
} finally {
  await rm(stagingDir, { recursive: true, force: true })
}
