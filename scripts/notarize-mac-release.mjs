import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// A single notary request can stall on Apple's side for hours. `notarytool --wait`
// therefore gets an explicit --timeout, and a fresh submission is made on retry
// only after checking whether the previous submission finished or was rejected.
// Every attempt is bounded so a bad day at Apple fails with full diagnostics.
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

function submissionIdFrom(output) {
  const match =
    output.match(/\bid:\s*([0-9a-f-]{36})/i) ?? output.match(/"id"\s*:\s*"([0-9a-f-]{36})"/i)
  return match ? match[1] : undefined
}

function parseNotaryResult(stdout, stderr) {
  const combined = `${stdout ?? ''}\n${stderr ?? ''}`.trim()
  let parsed
  const jsonStart = stdout?.indexOf('{') ?? -1
  const jsonEnd = stdout?.lastIndexOf('}') ?? -1
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      parsed = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1))
    } catch {
      parsed = undefined
    }
  }
  return {
    id: typeof parsed?.id === 'string' ? parsed.id : submissionIdFrom(combined),
    status: typeof parsed?.status === 'string' ? parsed.status : undefined,
    message: typeof parsed?.message === 'string' ? parsed.message : undefined,
    combined
  }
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

class FatalNotarizationError extends Error {}

async function runNotarytool(args, maxBuffer = 20 * 1024 * 1024) {
  try {
    const { stdout, stderr } = await execFileAsync('xcrun', ['notarytool', ...args], { maxBuffer })
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' }
  } catch (error) {
    return {
      ok: false,
      stdout: typeof error?.stdout === 'string' ? error.stdout : '',
      stderr: typeof error?.stderr === 'string' ? error.stderr : '',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

async function printSubmissionLog(submissionId, authArgs) {
  if (!submissionId) return
  const logResult = await runNotarytool(['log', submissionId, ...authArgs])
  const logBody = `${logResult.stdout}\n${logResult.stderr}`.trim()
  if (logBody) {
    console.error(`Apple notarization log for ${submissionId}:\n${redact(logBody)}`)
  } else if (!logResult.ok && logResult.message) {
    console.error(
      `Failed to fetch Apple notarization log for ${submissionId}: ${redact(logResult.message)}`
    )
  }
}

async function inspectSubmission(submissionId, authArgs) {
  const infoResult = await runNotarytool([
    'info',
    submissionId,
    ...authArgs,
    '--output-format',
    'json'
  ])
  const parsed = parseNotaryResult(infoResult.stdout, infoResult.stderr)
  return { ...infoResult, ...parsed }
}

async function stapleAndValidate(targetAppPath) {
  await execFileAsync('xcrun', ['stapler', 'staple', targetAppPath], {
    maxBuffer: 10 * 1024 * 1024
  })
  await execFileAsync('xcrun', ['stapler', 'validate', targetAppPath], {
    maxBuffer: 10 * 1024 * 1024
  })
  console.log('Notarization ticket stapled and validated')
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
  const zipStats = await stat(zipPath)
  const zipSizeMb = (zipStats.size / (1024 * 1024)).toFixed(1)
  console.log(`Prepared notarization archive ${basename(zipPath)} (${zipSizeMb} MiB)`)

  const submissionIds = []
  let lastErrorMessage
  let accepted = false

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    // Before uploading another archive, check whether a previous timed-out
    // submission finished during the retry delay or was deterministically rejected.
    for (const previousId of submissionIds) {
      const info = await inspectSubmission(previousId, authArgs)
      if (info.status === 'Accepted') {
        console.log(`Previous submission ${previousId} is now Accepted`)
        await stapleAndValidate(appPath)
        accepted = true
        break
      }
      if (info.status === 'Invalid' || info.status === 'Rejected') {
        await printSubmissionLog(previousId, authArgs)
        throw new FatalNotarizationError(
          `macOS notarization rejected by Apple (submission ${previousId}, status ${info.status})`
        )
      }
    }
    if (accepted) break

    const started = Date.now()
    console.log(
      `Notarization attempt ${attempt}/${MAX_ATTEMPTS} for ${basename(appPath)} ` +
        `(wait timeout ${NOTARIZE_TIMEOUT})`
    )

    const submitResult = await runNotarytool([
      'submit',
      zipPath,
      ...authArgs,
      '--wait',
      '--timeout',
      NOTARIZE_TIMEOUT,
      '--output-format',
      'json'
    ])
    const elapsedSec = Math.round((Date.now() - started) / 1000)
    const parsed = parseNotaryResult(submitResult.stdout, submitResult.stderr)
    if (parsed.id && !submissionIds.includes(parsed.id)) {
      submissionIds.push(parsed.id)
    }

    if (parsed.status === 'Accepted') {
      console.log(
        `Notarization accepted${parsed.id ? ` (submission ${parsed.id})` : ''} in ${elapsedSec}s`
      )
      await stapleAndValidate(appPath)
      accepted = true
      break
    }

    if (parsed.status === 'Invalid' || parsed.status === 'Rejected') {
      if (parsed.combined) {
        console.error(`notarytool output: ${redact(parsed.combined)}`)
      }
      await printSubmissionLog(parsed.id, authArgs)
      throw new FatalNotarizationError(
        `macOS notarization rejected by Apple${parsed.id ? ` (submission ${parsed.id})` : ''}: status=${parsed.status}`
      )
    }

    const detail = parsed.combined || submitResult.message || `status=${parsed.status || 'unknown'}`
    lastErrorMessage = `Notarization attempt ${attempt}/${MAX_ATTEMPTS} did not complete in ${elapsedSec}s${parsed.id ? ` (submission ${parsed.id})` : ''}: ${redact(detail)}`
    console.error(lastErrorMessage)

    if (attempt < MAX_ATTEMPTS && RETRY_DELAY_MS > 0) {
      await delay(RETRY_DELAY_MS)
    }
  }

  if (!accepted) {
    throw new Error(
      `macOS notarization failed after ${MAX_ATTEMPTS} bounded attempt(s): ${lastErrorMessage || 'unknown error'}`
    )
  }
} finally {
  await rm(stagingDir, { recursive: true, force: true })
}
