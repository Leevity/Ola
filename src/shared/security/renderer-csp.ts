/**
 * Shared Electron renderer Content-Security-Policy definitions.
 *
 * Production policy forbids inline scripts and JS eval while allowing
 * WebAssembly compilation for IronRDP (`script-src 'self' 'wasm-unsafe-eval'`),
 * blocks plugins (`object-src 'none'`), locks `<base>` and `<form>` targets,
 * and permits `ola-media:` and `ola-draw-asset:` for privileged local media.
 */

export const PRODUCTION_RENDERER_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'self'; form-action 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https: ola-draw-asset: ola-media:; media-src 'self' ola-media: blob: data: https:; connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; frame-src 'self' http://localhost:* http://127.0.0.1:*"

// Vite's development React refresh client needs inline module code. Keep that
// exception limited to the local dev server; packaged renderer HTML uses the
// strict production policy above.
export const DEVELOPMENT_RENDERER_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' http://localhost:5173; object-src 'none'; base-uri 'self'; form-action 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https: ola-draw-asset: ola-media:; media-src 'self' ola-media: blob: data: https:; connect-src 'self' https: wss: ws: http://localhost:* http://127.0.0.1:*; frame-src 'self' http://localhost:* http://127.0.0.1:*"
