// Entry point for ola-job-apply sandboxed JS extension.
// Loads modular handlers from handlers/*.js in deterministic dependency order.
;(() => {
  globalThis.olaExtension = globalThis.olaExtension || { handlers: {} }
  globalThis.olaExtension.handlers = globalThis.olaExtension.handlers || {}
  globalThis.olaJobApply = globalThis.olaJobApply || {}

  const modules = [
    'handlers/store.js',
    'handlers/config.js',
    'handlers/resume.js',
    'handlers/playbook.js',
    'handlers/discovery.js',
    'handlers/runner.js',
    'handlers/report.js'
  ]

  for (const mod of modules) {
    __olaLoadLocal(mod)
  }
})()
