import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// `notarytool submit --wait` uses a single long-lived polling loop that aborts on
// transient `-1009` network blips and abandons submissions on timeout. Instead we
// submit with `--no-wait` to get a submission ID immediately, then poll with
// `notarytool info` every 30s so transient network errors never discard a queued
// submission, and optionally send at most one backup submission after 30 minutes
// while continuing to poll the original submission too.
const POLL_INTERVAL_MS = Number(process.env.OLA_NOTARIZE_POLL_INTERVAL_MS || '30000')
const TOTAL_TIMEOUT_MS = Number(process.env.OLA_NOTARIZE_TOTAL_TIMEOUT_MS || String(75 * 60 * 1000))
const RESUBMIT_AFTER_MS = Number(
  process.env.OLA_NOTARIZE_RESUBMIT_AFTER_MS || String(30 * 60 * 1000)
)
const UPLOAD_ATTEMPTS = Number(process.env.OLA_NOTARIZE_UPLOAD_ATTEMPTS || '3')
const UPLOAD_RETRY_DELAY_MS = Number(process.env.OLA_NOTARIZE_UPLOAD_RETRY_DELAY_MS || '10000')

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

if (!Number.isFinite(POLL_INTERVAL_MS) || POLL_INTERVAL_MS < 1000) {
  throw new Error(`OLA_NOTARIZE_POLL_INTERVAL_MS must be >= 1000: ${POLL_INTERVAL_MS}`)
}
if (!Number.isFinite(TOTAL_TIMEOUT_MS) || TOTAL_TIMEOUT_MS < 1000) {
  throw new Error(`OLA_NOTARIZE_TOTAL_TIMEOUT_MS must be >= 1000: ${TOTAL_TIMEOUT_MS}`)
}
if (!Number.isFinite(RESUBMIT_AFTER_MS) || RESUBMIT_AFTER_MS < 0) {
  throw new Error(`OLA_NOTARIZE_RESUBMIT_AFTER_MS must be >= 0: ${RESUBMIT_AFTER_MS}`)
}
if (!Number.isInteger(UPLOAD_ATTEMPTS) || UPLOAD_ATTEMPTS < 1) {
  throw new Error(`OLA_NOTARIZE_UPLOAD_ATTEMPTS must be a positive integer: ${UPLOAD_ATTEMPTS}`)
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

async function submitArchive(zipPath, authArgs, label) {
  let lastDetail = 'unknown upload error'
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
    const started = Date.now()
    console.log(
      `Uploading ${label} notarization archive ${basename(zipPath)} (upload ${attempt}/${UPLOAD_ATTEMPTS})`
    )
    const result = await runNotarytool([
      'submit',
      zipPath,
      ...authArgs,
      '--no-wait',
      '--output-format',
      'json'
    ])
    const parsed = parseNotaryResult(result.stdout, result.stderr)
    const elapsedSec = Math.round((Date.now() - started) / 1000)
    if (result.ok && parsed.id) {
      console.log(`Submitted ${label} in ${elapsedSec}s (submission ${parsed.id})`)
      return parsed.id
    }
    lastDetail = redact(parsed.combined || result.message || 'missing submission id')
    console.warn(
      `Notarization upload ${attempt}/${UPLOAD_ATTEMPTS} failed after ${elapsedSec}s: ${lastDetail}`
    )
    if (attempt < UPLOAD_ATTEMPTS && UPLOAD_RETRY_DELAY_MS > 0) {
      await delay(UPLOAD_RETRY_DELAY_MS)
    }
  }
  throw new Error(
    `Failed to submit ${label} notarization archive after ${UPLOAD_ATTEMPTS} upload attempt(s): ${lastDetail}`
  )
}

async function printNotaryHistory(authArgs) {
  const historyResult = await runNotarytool(['history', ...authArgs])
  const text = `${historyResult.stdout}\n${historyResult.stderr}`.trim()
  if (!text) return
  const lines = redact(text).split(/\r?\n/).slice(0, 30)
  console.log(`Recent Apple notarization history:\n${lines.join('\n')}`)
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

  await printNotaryHistory(authArgs)

  const startTime = Date.now()
  const primaryId = await submitArchive(zipPath, authArgs, 'primary')
  const submissionIds = [primaryId]
  const lastLoggedStatus = new Map()
  let backupSubmitted = false
  let acceptedId

  while (Date.now() - startTime < TOTAL_TIMEOUT_MS) {
    const elapsedMs = Date.now() - startTime
    const elapsedSec = Math.round(elapsedMs / 1000)

    if (!backupSubmitted && RESUBMIT_AFTER_MS > 0 && elapsedMs >= RESUBMIT_AFTER_MS) {
      backupSubmitted = true
      try {
        const backupId = await submitArchive(zipPath, authArgs, 'backup')
        if (!submissionIds.includes(backupId)) {
          submissionIds.push(backupId)
        }
      } catch (error) {
        console.warn(
          `[+${elapsedSec}s] Backup submission skipped after upload error: ${redact(error instanceof Error ? error.message : String(error))}`
        )
      }
    }

    for (const submissionId of submissionIds) {
      const info = await inspectSubmission(submissionId, authArgs)
      if (!info.ok && !info.status) {
        console.warn(
          `[+${elapsedSec}s] Transient error polling ${submissionId}; will retry: ${redact(info.combined || info.message || 'unknown error')}`
        )
        continue
      }

      if (info.status === 'Accepted') {
        console.log(`[+${elapsedSec}s] Submission ${submissionId}: Accepted`)
        acceptedId = submissionId
        break
      }

      if (info.status === 'Invalid' || info.status === 'Rejected') {
        console.error(`[+${elapsedSec}s] Submission ${submissionId}: ${info.status}`)
        await printSubmissionLog(submissionId, authArgs)
        throw new Error(
          `macOS notarization rejected by Apple (submission ${submissionId}, status ${info.status})`
        )
      }

      const statusLabel = info.status || 'unknown'
      const previous = lastLoggedStatus.get(submissionId)
      if (previous !== statusLabel || elapsedSec % 120 < Math.ceil(POLL_INTERVAL_MS / 1000)) {
        console.log(`[+${elapsedSec}s] Submission ${submissionId}: ${statusLabel}`)
        lastLoggedStatus.set(submissionId, statusLabel)
      }
    }

    if (acceptedId) break

    const remainingMs = TOTAL_TIMEOUT_MS - (Date.now() - startTime)
    if (remainingMs <= 0) break
    await delay(Math.min(POLL_INTERVAL_MS, remainingMs))
  }

  if (!acceptedId) {
    throw new Error(
      `macOS notarization timed out after ${Math.round((Date.now() - startTime) / 1000)}s ` +
        `(submissions: ${submissionIds.join(', ')})`
    )
  }

  await stapleAndValidate(appPath)
} finally {
  await rm(stagingDir, { recursive: true, force: true })
}
