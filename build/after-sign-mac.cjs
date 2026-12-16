const path = require('node:path')
const { pathToFileURL } = require('node:url')

const signingIdentity = process.env.OLA_MAC_CODESIGN_IDENTITY || '-'

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') {
    return
  }

  const appName = `${context.packager.appInfo.productFilename}.app`
  const appPath = path.join(context.appOutDir, appName)

  if (!require('node:fs').existsSync(appPath)) {
    throw new Error(`Expected macOS app bundle not found: ${appPath}`)
  }

  const hasReleaseSigning = signingIdentity !== '-' && Boolean(process.env.CSC_LINK)
  if (hasReleaseSigning) {
    await context.packager.codeSigningInfo.value
  }

  const sign = await import(
    pathToFileURL(path.join(__dirname, '..', 'scripts', 'desktop-native-mac-sign.mjs')).href
  )
  await sign.signDesktopNativeBinaries({
    appPath,
    executable: context.packager.appInfo.productFilename,
    identity: signingIdentity
  })

  if (!hasReleaseSigning) {
    const { execFileSync } = require('node:child_process')
    const runCodesign = (args) => execFileSync('codesign', args, { stdio: 'inherit' })

    runCodesign(['--force', '--deep', '--sign', signingIdentity, '--timestamp=none', appPath])
    runCodesign(['--verify', '--deep', '--strict', '--verbose=2', appPath])
  }

  await sign.verifyDesktopNativeSignatures({
    appPath,
    executable: context.packager.appInfo.productFilename,
    requireSignature: false
  })
}
