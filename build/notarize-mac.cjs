const path = require('node:path')
const { execFileSync } = require('node:child_process')

// electron-builder's built-in `notarize: true` calls `notarytool submit --wait` with no
// timeout, so a request stuck at Apple hangs the whole build for hours. Release
// packaging disables that built-in step (-c.mac.notarize=false) and notarizes here
// instead, after codesigning but before dmg/zip creation, using a bounded script.
//
// This hook only fires when electron-builder actually signed the app (didSign=true).
// Unsigned builds pass -c.mac.identity=null, so no signature, no hook, no notarization.
exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return
  }

  // Guard against any path where electron-builder signalled didSign but no release
  // credentials were injected (e.g. an ad-hoc or unsigned staging build). The
  // bounded notarizer requires real credentials and would fail loudly here.
  if (!process.env.CSC_LINK && !process.env.APPLE_KEYCHAIN_PROFILE) {
    console.log('Skipping notarization: no signing credentials in environment')
    return
  }

  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`
  )
  const script = path.join(__dirname, '..', 'scripts', 'notarize-mac-release.mjs')

  console.log(`Notarizing signed macOS app with bounded timeout: ${appPath}`)
  execFileSync(process.execPath, [script, appPath], { stdio: 'inherit' })
}
