import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const WebSocket = require('ws')

const root = process.cwd()
const port = 9250 + Math.floor(Math.random() * 100)
// The packaged harness already boots against a throwaway data root; the source
// harness has to match, otherwise this check reads and writes the real ~/.ola.
const dataRoot = mkdtempSync(join(tmpdir(), 'ola-electron-e2e-'))
const userDataDir = join(dataRoot, 'electron-user-data')
writeFileSync(join(dataRoot, '.ola-e2e-root'), 'OLA_ISOLATED_E2E_ROOT\n')
// An isolated root is a brand-new install, so the app would stop on the
// onboarding screen; mark it completed to enter the workspace like a real user.
writeFileSync(
  join(dataRoot, 'settings.json'),
  JSON.stringify({
    'ola-settings': {
      state: { onboardingCompleted: true, onboardingCompletedAt: Date.now() },
      version: 29
    }
  }),
  'utf8'
)
// The translate step needs a real conversation, and a CI runner has no prior state,
// so the harness brings its own OpenAI-compatible fixture and points a provider at it.
const { OLA_E2E_DEEPSEEK_API_KEY: deepSeekKey, ...electronEnv } = process.env
const useRealDeepSeek = Boolean(deepSeekKey)
const modelName = useRealDeepSeek ? 'DeepSeek Chat' : 'E2E Startup Model'
const startupPrompt = useRealDeepSeek
  ? '请只回复：Ola DeepSeek UI 对话测试通过。'
  : 'E2E startup prompt: summarise this workspace in one line.'
const startupReply = useRealDeepSeek
  ? 'Ola DeepSeek UI 对话测试通过。'
  : 'E2E startup reply: the workspace is ready.'
const followupPrompt = useRealDeepSeek
  ? '请把你上一条回复原样复述一次，然后另起一行写：第二轮通过。'
  : 'E2E queued follow-up during the current run.'
const stopPrompt = '请只回复：这条消息将用于测试结束按钮。'
let releaseStartupReply
let stopRequestReached = false
const modelTranscript = []
const modelServer = createServer((request, response) => {
  const requestPath = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
  if (requestPath === '/workbench-browser') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<title>Ola browser fixture</title><h1>Ola browser fixture</h1>')
    return
  }
  if (requestPath !== '/v1/chat/completions') {
    response.writeHead(404).end()
    return
  }
  let body = ''
  request.setEncoding('utf8')
  request.on('data', (chunk) => {
    body += chunk
  })
  request.on('end', async () => {
    modelTranscript.push(body)
    if (useRealDeepSeek) {
      try {
        const payload = JSON.parse(body)
        const isStartup = payload.messages.some(
          (message) =>
            message.role === 'user' && JSON.stringify(message.content).includes(startupPrompt)
        )
        if (!releaseStartupReply && isStartup) {
          await new Promise((resolve) => {
            releaseStartupReply = resolve
          })
        }
        const upstream = await fetch('https://api.deepseek.com/chat/completions', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${deepSeekKey}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify({ ...payload, model: 'deepseek-chat' }),
          signal: AbortSignal.timeout(45_000)
        })
        if (JSON.stringify(payload.messages.at(-1)?.content ?? '').includes(stopPrompt)) {
          stopRequestReached = upstream.ok
          if (!response.destroyed) {
            await new Promise((resolve) => response.once('close', resolve))
          }
          await upstream.body?.cancel()
          return
        }
        response.writeHead(upstream.status, {
          'content-type': upstream.headers.get('content-type') ?? 'application/json'
        })
        for await (const chunk of upstream.body) response.write(chunk)
        response.end()
      } catch {
        if (!response.headersSent) response.writeHead(502)
        response.end()
      }
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const finish = () =>
      response.end(
        `data: {"choices":[{"delta":{"content":${JSON.stringify(startupReply)}}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":24000,"completion_tokens":20}}\n\ndata: [DONE]\n\n`
      )
    if (modelTranscript.length === 1 && body.includes(startupPrompt)) {
      response.flushHeaders()
      releaseStartupReply = finish
    } else {
      finish()
    }
  })
})
await new Promise((resolveListen) => modelServer.listen(0, '127.0.0.1', resolveListen))
const modelAddress = modelServer.address()
if (!modelAddress || typeof modelAddress === 'string') {
  throw new Error('The model fixture server did not bind to a port')
}
writeFileSync(
  join(dataRoot, 'config.json'),
  JSON.stringify({
    'ola-providers': {
      state: {
        providers: [
          {
            id: 'e2e-startup-provider',
            name: 'E2E Startup Provider',
            type: 'openai-chat',
            apiKey: '',
            baseUrl: `http://127.0.0.1:${modelAddress.port}/v1`,
            enabled: true,
            requiresApiKey: false,
            createdAt: Date.now(),
            models: [
              {
                id: 'e2e-startup-model',
                name: modelName,
                enabled: true,
                category: 'chat',
                contextLength: 100_000
              }
            ]
          }
        ],
        activeProviderId: 'e2e-startup-provider',
        activeModelId: 'e2e-startup-model'
      },
      version: 0
    }
  }),
  'utf8'
)
const evidenceDir =
  process.env.OLA_E2E_EVIDENCE_DIR || join(root, 'docs/migrations/ts-runtime/evidence')
const evidenceDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
}).format(new Date())
const screenshotPath = join(evidenceDir, `electron-startup-${evidenceDate}.png`)
mkdirSync(evidenceDir, { recursive: true })

// Resolve the Electron binary through the package entry point so the launcher
// works on every platform; spawning node_modules/.bin/electron by name fails on
// Windows because the extension-less shim is not executable there.
const electronBinary = require('electron')

const spawnedAt = Date.now()
const child = spawn(
  electronBinary,
  [
    root,
    '--no-sandbox',
    '--disable-gpu',
    // The suite runner keeps the window in the background; without these switches
    // Chromium throttles frames for an occluded window, so every enter/exit
    // animation freezes and coordinate clicks land on a half-moved panel.
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`
  ],
  {
    cwd: root,
    env: { ...electronEnv, OLA_E2E_DATA_ROOT: dataRoot },
    stdio: ['ignore', 'pipe', 'pipe']
  }
)

let stdout = ''
let stderr = ''
child.stdout.on('data', (chunk) => {
  stdout += chunk.toString()
})
child.stderr.on('data', (chunk) => {
  stderr += chunk.toString()
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function captureSettings(ws) {
  const evaluate = async (expression) => {
    const result = await cdp(ws, 'Runtime.evaluate', { expression, returnByValue: true })
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result?.value
  }
  const buttons = (selector) => `Array.from(document.querySelectorAll(${JSON.stringify(selector)}))`
  const click = async (selector, index = 0) => {
    const target = `${buttons(selector)}[${index}]`
    await waitFor(ws, `${target}?.getClientRects().length`, `${selector} #${index}`)
    await evaluate(`${target}.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})`)
    await sleep(100)
    const point = await evaluate(`(() => {
      const node = ${target}; const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return node.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    })()`)
    if (!point) {
      const message = `Settings control is clipped or covered: ${selector} #${index}`
      if (process.env.OLA_E2E_SETTINGS_VISUAL !== 'baseline') throw new Error(message)
      console.warn(message)
      await evaluate(`${target}.click()`)
    } else {
      await clickAt(ws, point.x, point.y)
    }
    await sleep(200)
  }
  const metrics = []
  const issues = []
  const shot = async (name) => {
    const state = await evaluate(`(() => {
      const page = document.querySelector('.settings-page');
      const root = document.querySelector('.settings-dialog[data-state="open"]') ?? page;
      const shown = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
      const label = (el) => (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.title || '').trim().replace(/\\s+/g,' ').slice(0, 100);
      const controls = [...root.querySelectorAll('button,input,select,textarea,[role=combobox],a[href]')].filter(shown);
      return {
        heading: page.querySelector('aside + div > div')?.innerText,
        tiny: controls.filter(el => label(el) && parseFloat(getComputedStyle(el).fontSize) < 12).map(label),
        overflow: [root, ...root.querySelectorAll('div,section,nav')].filter(el => shown(el) && el.scrollWidth > el.clientWidth + 3 && ['auto','scroll','hidden','clip'].includes(getComputedStyle(el).overflowX)).map(el => [label(el), el.clientWidth, el.scrollWidth]),
        tabs: [...root.querySelectorAll('[role=tab], [aria-pressed=true]')].filter(shown).map(label)
      };
    })()`)
    const image = await cdp(ws, 'Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(evidenceDir, `${name}.png`), Buffer.from(image.data, 'base64'))
    metrics.push({ name, ...state })
    if (state.tiny.length || state.overflow.length) issues.push(name)
    writeFileSync(join(evidenceDir, 'settings-metrics.json'), JSON.stringify(metrics, null, 2))
  }
  const page = '.settings-page'
  const nav = `${page} aside nav button`
  const hub = `${page} .sticky.top-0 > button[aria-pressed], ${page} [data-settings-hub-tabs] > button[aria-pressed]`
  const internal = '[role=tablist] > [role=tab]'
  const select = async (selector, index = 0) => {
    await click(selector, index)
    const tab = `${buttons(selector)}[${index}]`
    await waitFor(
      ws,
      `['aria-pressed','aria-selected'].some(attr => ${tab}?.getAttribute(attr) === 'true')`,
      `${selector} #${index} selected`
    )
  }
  const scan = async (selector, prefix, count) => {
    const found = await evaluate(`${buttons(selector)}.length`)
    if (found !== count) throw new Error(`${prefix}: found ${found} tabs, expected ${count}`)
    for (let i = 0; i < count; i++) {
      await select(selector, i)
      await shot(`${prefix}-${i + 1}`)
    }
  }
  const clickLabel = async (selector, pattern) => {
    const match = `${buttons(selector)}.findIndex(el => el.getClientRects().length && ${pattern}.test(el.innerText.trim()))`
    await waitFor(ws, `${match} >= 0`, `settings control ${pattern}`)
    await click(selector, await evaluate(match))
  }
  const dialog = '.settings-dialog[data-state="open"]'
  const captureDialog = async (name) => {
    await waitFor(ws, `document.querySelector(${JSON.stringify(dialog)})`, name)
    await shot(name)
    await click(`${dialog} [data-slot=dialog-close]`)
    await waitFor(ws, `!document.querySelector('.settings-dialog')`, `${name} to close`)
  }
  for (const [size, width, height] of [
    ['regular', 1200, 820],
    ['narrow', 660, 470]
  ]) {
    await cdp(ws, 'Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false
    })
    const account = await evaluate(
      `${buttons('button')}.findIndex(el => /未登录|Not signed in/i.test(el.innerText))`
    )
    if (account < 0) throw new Error('Account menu trigger missing')
    await click('button', account)
    const menu = '[role=menuitem]'
    const settings = await evaluate(
      `${buttons(menu)}.findIndex(el => el.querySelector('.lucide-settings'))`
    )
    if (settings < 0) throw new Error('Settings entry missing from the account menu')
    await click(menu, settings)
    await waitFor(ws, `document.querySelector('${page}')`, 'settings overlay')
    const pages = await evaluate(`${buttons(nav)}.map(el => el.title)`)
    if (pages.length !== 7)
      throw new Error(`Expected seven settings pages: ${JSON.stringify(pages)}`)
    for (const [index, id] of [
      'general',
      'provider',
      'permission',
      'system',
      'plugin',
      'memory',
      'pet'
    ].entries()) {
      const name = `settings-${size}-${id}`
      await click(nav, index)
      await waitFor(ws, `${buttons(nav)}[${index}].getAttribute('aria-current') === 'page'`, id)
      await shot(name)
      if (id === 'general' || id === 'permission') {
        await scan(hub, name, id === 'general' ? 2 : 3)
        if (id === 'permission') {
          await select(hub, 1)
          await clickLabel(`${page} button`, '/^(启用|Enable)$/i')
          await captureDialog(`${name}-credential-template`)
        }
      } else if (id === 'provider') {
        for (const [modeIndex, mode] of ['simple', 'account', 'advanced'].entries()) {
          await select(`${page} [data-provider-modes] > button`, modeIndex)
          await shot(`${name}-${mode}`)
          if (mode === 'simple') {
            await clickLabel(`${page} button`, '/^(添加模型来源|Add Model Source)$/i')
            await captureDialog(`${name}-add-source`)
          }
        }
        if (size === 'narrow') {
          const picker = `${page} button[aria-controls="settings-provider-list"]`
          await click(picker)
          await waitFor(
            ws,
            `document.querySelector('#settings-provider-list input')?.getClientRects().length`,
            'provider search'
          )
          await shot(`${name}-picker`)
          await click(picker)
          await clickLabel(`${page} button`, '/添加自定义服务商|Add Custom Provider/i')
        } else {
          await click(`${page} #settings-provider-list button[title]:has(.lucide-plus)`)
        }
        await captureDialog(`${name}-custom-provider`)
        await clickLabel(`${page} button`, '/提交服务商|Request Provider/i')
        await captureDialog(`${name}-catalog-feedback`)
        await click(`${page} .provider-settings-container button:has(.lucide-refresh-cw) + button`)
        await waitFor(
          ws,
          `!document.querySelector('.provider-settings-container')`,
          'model routing panel'
        )
        await shot(`${name}-routing`)
        const search = `${page} aside input`
        await click(search)
        await cdp(ws, 'Input.insertText', { text: 'Model Management' })
        await clickLabel(nav, '/模型管理|Model Management/i')
        await waitFor(
          ws,
          `/模型管理|Model Management/i.test(document.querySelector('.settings-page aside + div > div')?.innerText)`,
          'model management panel'
        )
        await shot(`${name}-model-management`)
      } else if (id === 'plugin') {
        for (let i = 1; i < 6; i++) {
          await select(hub, i)
          await shot(`${name}-hub-${i + 1}`)
          if (i === 1) await scan(`${page} ${internal}`, `${name}-skills`, 2)
          if (i === 4) {
            const panes = `${page} .channel-settings-mobile-switch > button`
            if (await evaluate(`${buttons(panes)}[0]?.getClientRects().length`)) {
              await waitFor(ws, `!${buttons(panes)}[1]?.disabled`, 'channel selection')
              await scan(panes, `${name}-channel`, 2)
            }
          }
        }
        await select(hub)
        await select(`${page} #capability-tab-builtin`)
        await scan(`${page} .app-plugin-tab-list [role=tab]`, `${name}-builtin`, 4)
        await select(`${page} #capability-tab-custom`)
        await shot(`${name}-custom`)
        await select(`${page} #capability-tab-builtin`)
      } else if (id === 'memory') {
        const memoryTabs = `${page} button`
        for (const label of [
          /^SOUL(?:\.md)?$/i,
          /^USER(?:\.md)?$/i,
          /^MEMORY(?:\.md)?$/i,
          /^Daily|今日记忆/i
        ]) {
          const index = await evaluate(
            `${buttons(memoryTabs)}.findIndex(el => ${label}.test(el.innerText.trim()))`
          )
          if (index < 0) throw new Error(`Missing memory tab ${label}`)
          await select(memoryTabs, index)
          await shot(`${name}-file-${label.source.match(/\w+/)[0].toLowerCase()}`)
        }
        await select(hub, 1)
        await shot(`${name}-profile`)
        await select(hub, 2)
        await scan(`${page} ${internal}`, `${name}-work-modes`, 3)
      } else if (id === 'pet') {
        const edit = `${page} button[title]`
        const index = await evaluate(
          `${buttons(edit)}.findIndex(el => /^(编辑|Edit)$/i.test(el.title))`
        )
        if (index < 0) throw new Error('No pet editor')
        await click(edit, index)
        await scan(
          '.settings-dialog .flex.flex-wrap.gap-1 > button.h-7, .settings-dialog [data-pet-editor-tabs] > button',
          `${name}-editor`,
          4
        )
        await click('.settings-dialog [data-slot=dialog-close]')
        await waitFor(ws, `!document.querySelector('.settings-dialog')`, 'pet editor to close')
      }
    }
    await click(`${page} aside + div > div:first-child button`)
    await waitFor(ws, `!document.querySelector('${page}')`, 'settings overlay to close')
  }
  const passed = issues.length === 0
  console.log(JSON.stringify({ passed, screenshots: metrics.length, issues, evidenceDir }, null, 2))
  if (!passed && process.env.OLA_E2E_SETTINGS_VISUAL !== 'baseline')
    throw new Error('Settings layout violations')
}

async function pressEscape(ws) {
  for (const type of ['keyDown', 'keyUp']) {
    await cdp(ws, 'Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 53
    })
  }
  await sleep(250)
}

async function getTargets() {
  const response = await fetch(`http://127.0.0.1:${port}/json`)
  if (!response.ok) throw new Error(`DevTools endpoint returned ${response.status}`)
  return response.json()
}

async function waitForTarget() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const targets = await getTargets()
      const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      // Electron is still booting.
    }
    await sleep(500)
  }
  throw new Error('Timed out waiting for Electron page target')
}

function cdp(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1_000_000_000)
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString())
      if (message.id !== id) return
      ws.off('message', onMessage)
      if (message.error) reject(new Error(`${method}: ${message.error.message}`))
      else resolve(message.result)
    }
    ws.on('message', onMessage)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function clickAt(ws, x, y) {
  await cdp(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await cdp(ws, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1
  })
  await cdp(ws, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    clickCount: 1
  })
}

async function waitFor(ws, expression, description, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  let last
  for (;;) {
    const result = await cdp(ws, 'Runtime.evaluate', {
      expression: `(() => { try { return Boolean(${expression}) } catch (error) { return String(error) } })()`,
      returnByValue: true
    })
    last = result.result?.value
    if (last === true) return last
    if (Date.now() >= deadline) break
    await sleep(250)
  }
  const page = await cdp(ws, 'Runtime.evaluate', {
    expression: `({ hash: location.hash, title: document.title, tail: document.body?.innerText?.slice(-700) ?? '' })`,
    returnByValue: true
  })
  throw new Error(
    `Timed out waiting for ${description}: ${JSON.stringify({
      last,
      modelRequests: modelTranscript.length,
      page: page.result?.value,
      mainLogTail: `${stdout}${stderr}`.slice(-5500)
    })}`
  )
}

// Animation-driven UI (Framer Motion panels, Radix layers) only settles while the
// renderer keeps painting. An occluded or background window stops requestAnimationFrame,
// which leaves panels frozen mid-transition and swallows coordinate clicks, so record the
// frame health before every click and keep it in the failure diagnostics.
async function frameHealth(ws) {
  const result = await cdp(ws, 'Runtime.evaluate', {
    expression: `(async () => {
      const tick = await Promise.race([
        new Promise((resolve) => requestAnimationFrame(() => resolve('raf'))),
        new Promise((resolve) => setTimeout(() => resolve('starved'), 800)),
      ]);
      return { visibility: document.visibilityState, hasFocus: document.hasFocus(), tick };
    })()`,
    returnByValue: true,
    awaitPromise: true
  })
  return result.result?.value
}

async function captureWorkbench(ws) {
  const sidebar = '.workspace-sidebar-surface'
  const row = '[data-testid="session-status-row"]'
  const tab = '[data-session-tab-id]'
  const evaluate = (expression, socket = ws) =>
    cdp(socket, 'Runtime.evaluate', { expression, returnByValue: true }).then(
      (result) => result.result?.value
    )
  const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const click = (selector) => evaluate(`${query(selector)}?.click()`)
  const metrics = []
  const capture = async (name, socket = ws) => {
    await sleep(350)
    const state = await evaluate(
      `({
      viewport: [innerWidth, innerHeight],
      scale: devicePixelRatio,
      theme: document.documentElement.className,
      sidebar: ${query(sidebar)}?.getBoundingClientRect().width ?? 0,
      rows: [...document.querySelectorAll(${JSON.stringify(row)})].map((row) => ({
        width: Math.round(row.getBoundingClientRect().width), mode: row.dataset.usageMode
      }))
    })`,
      socket
    )
    const image = await cdp(socket, 'Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(evidenceDir, `workbench-${name}.png`), Buffer.from(image.data, 'base64'))
    metrics.push({ name, ...state })
  }
  const dimensions = async (width) =>
    cdp(ws, 'Emulation.setDeviceMetricsOverride', {
      width,
      height: 820,
      deviceScaleFactor: 1,
      mobile: false
    })
  const theme = async (value) => {
    await cdp(ws, 'Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value }]
    })
    await waitFor(ws, `document.documentElement.classList.contains('${value}')`, `${value} theme`)
  }
  await dimensions(1540)
  await evaluate(`document.querySelector('${tab} [role="tab"]')?.click()`)
  await theme('light')
  await waitFor(ws, `${query(row)}?.dataset.usageMode === 'full'`, 'full session usage row')
  const speed = `${row} [tabindex="0"]:has(.lucide-gauge)`
  await waitFor(
    ws,
    `/[0-9]/.test(${query(speed)}?.textContent ?? '')`,
    'recorded output token speed'
  )
  const speedPoint = await evaluate(`(() => {
    const rect = ${query(speed)}?.getBoundingClientRect()
    return rect && { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })()`)
  if (!speedPoint) throw new Error('The speed reading is not a hover target')
  await cdp(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...speedPoint })
  await waitFor(
    ws,
    `[...document.querySelectorAll('[role="tooltip"]')].some((node) => /tokens per second|每秒/.test(node.textContent))`,
    'generation speed tooltip'
  )
  await cdp(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
  await capture('light-sidebar')
  const inspector = 'button:has(.lucide-panel-right-open)'
  const rightPanel = '[data-tour="right-panel"]'
  if (await evaluate(`Boolean(${query(inspector)})`)) await click(inspector)
  await waitFor(ws, `${query(rightPanel)}?.clientWidth > 120`, 'right panel to open')
  await capture('light-inspector')
  const browserTarget = `http://127.0.0.1:${modelAddress.port}/workbench-browser`
  await evaluate(
    `${query(`${rightPanel} button:has(.lucide-plus)`)}?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`
  )
  const browserItem = `[...document.querySelectorAll('[role="menuitem"]')].find((item) => /^(浏览器|Browser)$/.test(item.textContent?.trim()))`
  await waitFor(ws, browserItem, 'browser inspector menu item')
  await evaluate(`(${browserItem}).click()`)
  const address = `${rightPanel} input`
  await waitFor(ws, query(address), 'browser address bar')
  await evaluate(`${query(address)}.focus()`)
  await cdp(ws, 'Input.insertText', { text: browserTarget })
  await cdp(ws, 'Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  })
  await cdp(ws, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  })
  await waitFor(ws, query('[data-testid="native-browser-host"]'), 'native browser host')
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if ((await getTargets()).some((target) => target.url === browserTarget)) break
    if (attempt === 29) throw new Error('Native browser did not load the local fixture')
    await sleep(250)
  }
  await capture('light-native-browser')
  const sessionRoute = await evaluate('location.hash')
  await evaluate(`window.location.hash = '#/settings/common/general'`)
  await waitFor(ws, query('.settings-page'), 'settings over native browser')
  await capture('light-settings-overlay')
  await evaluate(`window.location.hash = ${JSON.stringify(sessionRoute)}`)
  await waitFor(ws, `!${query('.settings-page')}`, 'settings overlay to close')
  await click(`${rightPanel} button:has(.lucide-panel-right-close)`)
  await waitFor(ws, `${query(rightPanel)}?.clientWidth === 0`, 'right panel to close')
  const terminal = 'button:has(.lucide-square-terminal)[aria-disabled="false"]'
  await waitFor(ws, query(terminal), 'project terminal toggle')
  await click(terminal)
  await waitFor(ws, query('.workspace-terminal-header'), 'project terminal dock to open')
  await capture('light-terminal-dock')
  await click(terminal)
  await waitFor(ws, `!${query('.workspace-terminal-header')}`, 'project terminal dock to close')
  const handle = `${sidebar} .cursor-col-resize`
  const before = await evaluate(`${query(sidebar)}?.getBoundingClientRect().width`)
  await evaluate(`(() => {
    const handle = ${query(handle)}
    const rect = handle.getBoundingClientRect()
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: rect.x }))
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: rect.x + 36 }))
    window.dispatchEvent(new MouseEvent('mouseup'))
  })()`)
  await waitFor(
    ws,
    `${query(sidebar)}?.getBoundingClientRect().width > ${before}`,
    'sidebar resize'
  )
  await theme('dark')
  await capture('dark-sidebar-resized')
  const toggle = '[data-testid="workbench-sidebar-toggle"]'
  await click(`${sidebar} button:has(.lucide-panel-left-close)`)
  await waitFor(ws, `!${query(sidebar)}`, 'sidebar to close')
  await capture('dark-sidebar-closed')
  await theme('light')
  await capture('light-sidebar-closed')
  await click(toggle)
  await waitFor(ws, query(sidebar), 'sidebar to reopen')
  await evaluate(
    `[...document.querySelectorAll('${sidebar} button')].find((button) => /^(新建对话|New chat)$/i.test(button.textContent?.trim()))?.click()`
  )
  const editor = '[role="textbox"][contenteditable="true"]'
  await waitFor(ws, `!${query(row)} && ${query(editor)}`, 'new conversation composer')
  await evaluate(`${query(editor)}.focus()`)
  await cdp(ws, 'Input.insertText', { text: 'E2E workbench: second conversation.' })
  await waitFor(ws, `${query('.composer-send')}?.disabled === false`, 'second conversation send')
  await click('.composer-send')
  await waitFor(ws, `document.querySelectorAll('${tab}').length === 2 && ${query(row)}`, 'two tabs')
  await waitFor(
    ws,
    `(() => {
    const owners = [...document.querySelectorAll('${tab} [data-session-tab-project]')]
      .map((owner) => owner.textContent.trim())
    return owners.length === 2 && owners.every(Boolean) && new Set(owners).size === 2
  })()`,
    'distinct labels for the project and unassigned conversations'
  )
  await evaluate(`(() => {
    const source = document.querySelector('${tab} [role="tab"][aria-selected="false"]')
    const target = ${query(row)}
    const dataTransfer = new DataTransfer()
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
  })()`)
  await waitFor(
    ws,
    `document.querySelectorAll('${row}').length === 2 && document.body.innerText.includes(${JSON.stringify(startupPrompt)}) && document.body.innerText.includes('E2E workbench: second conversation.')`,
    'both split conversation histories'
  )
  const paneWidths = await evaluate(
    `Array.from(document.querySelectorAll('${row}'), (row) => row.clientWidth)`
  )
  const shellWidth = await evaluate('innerWidth')
  await dimensions(Math.round(shellWidth + 720 - paneWidths[0] - paneWidths[1]))
  await waitFor(
    ws,
    `[...document.querySelectorAll('${row}')].every((row) => row.dataset.usageMode === 'compact' && row.clientWidth >= 320 && row.clientWidth <= 400)`,
    'two compact 320–400px rows'
  )
  await capture('light-split-compact')
  await theme('dark')
  await capture('dark-split-compact')
  const menu = 'button[aria-label="会话操作"], button[aria-label="Conversation actions"]'
  await evaluate(`(() => {
    const trigger = [...document.querySelectorAll(${JSON.stringify(menu)})].at(-1)
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  })()`)
  const openWindow = `[...document.querySelectorAll('[role="menuitem"]')].find((item) => /在新窗口打开|Open in new window/i.test(item.textContent))`
  await waitFor(ws, openWindow, 'detached window action')
  await evaluate(`(${openWindow}).click()`)
  let detached
  for (let attempt = 0; attempt < 40 && !detached; attempt += 1) {
    detached = (await getTargets()).find((target) => target.url?.includes('appView=session'))
    if (!detached) await sleep(250)
  }
  if (!detached?.webSocketDebuggerUrl) throw new Error('Detached session target did not open')
  const socket = new WebSocket(detached.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
  try {
    await waitFor(
      socket,
      `${query('[data-workbench-shell="detached"]')} && ${query(row)}`,
      'detached conversation shell'
    )
    await capture('detached', socket)
  } finally {
    socket.close()
  }
  if (useRealDeepSeek) {
    const taskPrompt =
      '请调用 Task 或 Agent 委派一个纯文本子任务，description 写 Ola delegation check，prompt 写“只回复 OLA-CHILD-VERIFIED，不调用工具”。不要自己模拟子任务输出。拿到子任务报告后只回复 OLA-PARENT-VERIFIED。不访问文件或网络。'
    await evaluate(`${query(editor)}.focus()`)
    await cdp(ws, 'Input.insertText', { text: taskPrompt })
    await waitFor(
      ws,
      `document.querySelector('.composer-send:not(:disabled):has(.lucide-send)')`,
      'delegation prompt ready'
    )
    await click('.composer-send:not(:disabled):has(.lucide-send)')
    const record = `[...document.querySelectorAll('[data-message-content] button')].find((button) => /^(完整记录|Full record)$/.test(button.textContent.trim()))`
    await waitFor(
      ws,
      `(${record}) && [...document.querySelectorAll('[data-testid="assistant-model-header"]')].some((header) => header.closest('[data-message-id]')?.textContent.includes('OLA-PARENT-VERIFIED'))`,
      'DeepSeek parent reply and delegated task record',
      60_000
    )
    await evaluate(`(${record}).click()`)
    await waitFor(
      ws,
      `${query(rightPanel)}?.innerText.includes('OLA-CHILD-VERIFIED')`,
      'actual child report in the inspector',
      20_000
    )
    await capture('deepseek-subagent')
    const collapse =
      'button[aria-label="关闭分屏对话"], button[aria-label="Close split conversation"]'
    await click(collapse)
    await waitFor(
      ws,
      `document.querySelectorAll('${row}').length === 1`,
      'return to a single conversation'
    )
    await evaluate(`${query(`[data-tour="composer"] ${editor}`)}.focus()`)
    await cdp(ws, 'Input.insertText', { text: stopPrompt })
    const send = '.composer-send:not(:disabled):has(.lucide-send)'
    await waitFor(ws, query(send), 'cancellation probe ready')
    await click(send)
    const stop = '.composer-send:has(.lucide-square)'
    await waitFor(ws, query(stop), 'primary stop action for the live request')
    const deadline = Date.now() + 25_000
    while (!stopRequestReached && Date.now() < deadline) await sleep(100)
    if (!stopRequestReached) throw new Error('DeepSeek did not accept the cancellation probe')
    await click(stop)
    await waitFor(
      ws,
      `!${query(stop)} && ${query(editor)}`,
      'stopping the DeepSeek turn restores the composer'
    )
    await capture('deepseek-stopped')
  }
  writeFileSync(join(evidenceDir, 'workbench-metrics.json'), JSON.stringify(metrics, null, 2))
}

function readSettingsRoutes() {
  const source = readFileSync(
    join(root, 'src/renderer/src/components/settings/settings-registry.ts'),
    'utf8'
  )
  const registrySource = source.slice(
    source.search(/export\s+const\s+SETTINGS_REGISTRY/),
    source.search(/const\s+pageById/)
  )
  const routes = []
  const pagePattern = /\{\s*id:\s*'([^']+)'[\s\S]*?section:\s*'([^']+)'[\s\S]*?\}/g
  for (const match of registrySource.matchAll(pagePattern)) {
    routes.push(`#/settings/${match[2]}/${match[1]}`)
  }
  if (routes.length === 0) throw new Error('Settings registry produced no routes')
  return routes
}

async function main() {
  let target
  try {
    target = await waitForTarget()
  } catch (error) {
    const details = [
      `Electron exit code: ${child.exitCode ?? 'still running'}`,
      stdout.trim() && `Electron stdout:\n${stdout.trim()}`,
      stderr.trim() && `Electron stderr:\n${stderr.trim()}`
    ]
      .filter(Boolean)
      .join('\n\n')
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${details}`)
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })

  const rendererErrors = []
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString())
    if (message.method === 'Runtime.exceptionThrown') {
      rendererErrors.push(message.params.exceptionDetails)
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      rendererErrors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '))
    }
  })

  await cdp(ws, 'Runtime.enable')
  await cdp(ws, 'Page.enable')
  const targetReadyMs = Date.now() - spawnedAt
  // Cold-start evidence: poll for the first React commit instead of relying on the
  // fixed settle sleep below, which would otherwise dominate the number.
  let firstPaintMs = null
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const probe = await cdp(ws, 'Runtime.evaluate', {
      expression: 'Boolean(document.querySelector("#root")?.firstElementChild)',
      returnByValue: true
    })
    if (probe.result?.value === true) {
      firstPaintMs = Date.now() - spawnedAt
      break
    }
    await sleep(100)
  }
  await sleep(4_000)

  const evaluation = await cdp(ws, 'Runtime.evaluate', {
    expression: `({
      title: document.title,
      url: location.href,
      bodyTextLength: document.body?.innerText?.length ?? 0,
      hasRoot: Boolean(document.querySelector('#root'))
    })`,
    returnByValue: true
  })
  const page = evaluation.result?.value
  if (!page?.hasRoot || !String(page.url).includes('out/renderer/index.html')) {
    throw new Error(`Unexpected Electron page state: ${JSON.stringify(page)}`)
  }
  const initialBodyText = await cdp(ws, 'Runtime.evaluate', {
    expression: 'document.body?.innerText ?? ""',
    returnByValue: true
  }).then((result) => String(result.result?.value ?? ''))
  if (/minified react error|出了点问题/i.test(initialBodyText)) {
    await cdp(ws, 'Runtime.evaluate', {
      expression: `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('错误详情') || button.textContent?.includes('Error details'))?.click()`
    })
    await sleep(150)
    const details = await cdp(ws, 'Runtime.evaluate', {
      expression: 'document.body?.innerText ?? ""',
      returnByValue: true
    })
    throw new Error(
      `Renderer crashed during startup. Details: ${String(details.result?.value ?? initialBodyText)}; CDP: ${JSON.stringify(rendererErrors)}`
    )
  }

  if (process.env.OLA_E2E_SETTINGS_VISUAL) {
    try {
      await captureSettings(ws)
      if (rendererErrors.length) throw new Error(JSON.stringify(rendererErrors))
    } finally {
      ws.close()
    }
    return
  }

  const settingsRoutes = readSettingsRoutes()
  const routes = [...settingsRoutes, '#/usage', '#/pet-studio']
  for (const route of routes) {
    await cdp(ws, 'Runtime.evaluate', {
      expression: `window.location.hash = ${JSON.stringify(route)}`
    })
    await sleep(350)
    const routeState = await cdp(ws, 'Runtime.evaluate', {
      expression: `({
        url: location.href,
        bodyTextLength: document.body?.innerText?.length ?? 0,
        bodyText: document.body?.innerText ?? '',
        hasRoot: Boolean(document.querySelector('#root'))
      })`,
      returnByValue: true
    })
    const value = routeState.result?.value
    if (
      !value?.hasRoot ||
      value.bodyTextLength < 80 ||
      /minified react error|出了点问题/i.test(value.bodyText)
    ) {
      await cdp(ws, 'Runtime.evaluate', {
        expression: `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('错误详情') || button.textContent?.includes('Error details'))?.click()`
      })
      const details = await cdp(ws, 'Runtime.evaluate', {
        expression: 'document.body?.innerText ?? ""',
        returnByValue: true
      })
      throw new Error(
        `Route smoke failed for ${route}: ${String(details.result?.value ?? JSON.stringify(value))}; CDP: ${JSON.stringify(rendererErrors)}`
      )
    }
  }

  await cdp(ws, 'Runtime.evaluate', { expression: `window.location.hash = '#/'` })
  await sleep(350)

  // Workbench v2 replaced the old sidebar/extension navigation with a single Tool Library
  // popover (data-testid="tool-library-trigger"). A full-page tool exposes a switcher in the
  // title bar instead of the library trigger, so each surface is opened from the workspace:
  // return to the conversation first, then pick the entry from the library. `sync`/`data` is a
  // retired surface and is intentionally no longer part of this smoke.
  const featureSurfaces = [
    {
      name: 'tasks',
      expectedTitle: /(Tasks|任务)$/i,
      menuItemLabel: /^(Tasks & Automation|Tasks automation|任务与自动化)$/i
    },
    {
      name: 'resources',
      expectedTitle: /(Resources|资源)$/i,
      menuItemLabel: /^(资源|Resources)$/i
    },
    { name: 'draw', expectedTitle: /(Drawing|Draw|绘图)$/i, menuItemLabel: /^(绘图|Draw)$/i },
    { name: 'skills', expectedTitle: /(技能|Skills|Tools)$/i, menuItemLabel: /^(技能|Skills)$/i },
    { name: 'souls', expectedTitle: /SOUL$/i, menuItemLabel: /^SOUL$/i }
  ]

  for (const surface of featureSurfaces) {
    // Leaving any previously opened full-page tool restores the Tool Library trigger.
    if (surface !== featureSurfaces[0]) {
      await cdp(ws, 'Runtime.evaluate', {
        expression: `document.querySelector('[data-testid="titlebar-back-to-conversation"]')?.click()`
      })
      await sleep(250)
    }
    const openedLibrary = await cdp(ws, 'Runtime.evaluate', {
      expression: `document.querySelector('[data-testid="tool-library-trigger"]')?.click(); true`,
      returnByValue: true
    })
    if (openedLibrary.result?.value !== true) {
      throw new Error(`Could not find the Tool Library trigger for ${surface.name}`)
    }
    await waitFor(
      ws,
      `(() => { const item = Array.from(document.querySelectorAll('button')).find((candidate) => ${surface.menuItemLabel}.test(candidate.textContent?.trim() ?? '')); if (!item) return false; item.click(); return true })()`,
      `${surface.name} entry in the Tool Library`
    )
    await sleep(700)
    const state = await cdp(ws, 'Runtime.evaluate', {
      expression: `({ title: document.querySelector('.workspace-titlebar-surface')?.textContent?.trim() ?? '', bodyTextLength: document.body?.innerText?.length ?? 0, bodyText: document.body?.innerText ?? '' })`,
      returnByValue: true
    })
    const value = state.result?.value
    if (
      !value ||
      !surface.expectedTitle.test(value.title) ||
      value.bodyTextLength < 80 ||
      /minified react error|出了点问题/i.test(value.bodyText)
    ) {
      throw new Error(`Feature surface smoke failed for ${surface.name}: ${JSON.stringify(value)}`)
    }
  }

  await cdp(ws, 'Runtime.evaluate', { expression: `window.location.hash = '#/usage'` })
  await sleep(250)
  await cdp(ws, 'Runtime.evaluate', { expression: `window.location.hash = '#/'` })
  await sleep(350)
  // A surface visited earlier in the flow can leave an overlay mounted, which then
  // swallows the coordinate click below.
  await pressEscape(ws)

  const accountTrigger = await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => { const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } }; const chain = (el) => { const out = []; let node = el; for (let i = 0; i < 5 && node; i += 1) { out.push({ tag: node.tagName, label: node.getAttribute('aria-label') || node.id || node.className?.toString().slice(0, 70), pointerEvents: getComputedStyle(node).pointerEvents, z: getComputedStyle(node).zIndex, position: getComputedStyle(node).position }); node = node.parentElement } return out }; const trigger = Array.from(document.querySelectorAll('button')).find((item) => /未登录|Not signed in/i.test(item.textContent ?? '')); if (!trigger) return null; trigger.scrollIntoView({ block: 'center' }); const rect = trigger.getBoundingClientRect(); const x = rect.x + rect.width / 2; const y = rect.y + rect.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, triggerBox: box(trigger), viewport: [innerWidth, innerHeight], hit: hit === trigger || trigger.contains(hit) ? 'trigger' : (hit?.getAttribute('aria-label') || hit?.id || hit?.className?.toString().slice(0, 80) || 'none'), hitBox: hit && hit !== trigger ? box(hit) : undefined, hitChain: hit ? chain(hit) : [], sidebarBox: box(document.querySelector('[class*="sidebar" i]') ?? document.body) } })()`,
    returnByValue: true
  })
  const accountTriggerPosition = accountTrigger.result?.value
  if (!accountTriggerPosition) throw new Error('Could not find the account menu trigger')
  if (accountTriggerPosition.hit !== 'trigger') {
    throw new Error(
      `Account menu trigger is not clickable: ${JSON.stringify({
        frameHealth: await frameHealth(ws),
        trigger: accountTriggerPosition
      })}`
    )
  }
  await clickAt(ws, accountTriggerPosition.x, accountTriggerPosition.y)
  await sleep(150)
  const openAccountAuth = await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => { const item = Array.from(document.querySelectorAll('[role="menuitem"]')).find((candidate) => /^(登录 Ola|Sign in to Ola)$/.test(candidate.textContent?.trim() ?? '')); if (!item) return false; item.click(); return true })()`,
    returnByValue: true
  })
  if (openAccountAuth.result?.value !== true) {
    const menuState = await cdp(ws, 'Runtime.evaluate', {
      expression: `({ items: Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim()), body: document.body?.innerText?.slice(-500) })`,
      returnByValue: true
    })
    throw new Error(`Could not open account sign-in: ${JSON.stringify(menuState.result?.value)}`)
  }
  await sleep(500)
  const accountPage = await cdp(ws, 'Runtime.evaluate', {
    expression: `({ heading: document.querySelector('h1')?.textContent?.trim() ?? '', signInTitle: document.querySelector('#ola-sign-in-title')?.textContent?.trim() ?? '', bodyTextLength: document.body?.innerText?.length ?? 0, bodyText: document.body?.innerText ?? '' })`,
    returnByValue: true
  })
  const accountPageValue = accountPage.result?.value
  if (
    !accountPageValue ||
    !/登录|sign in/i.test(accountPageValue.signInTitle) ||
    accountPageValue.bodyTextLength < 80 ||
    /minified react error|出了点问题/i.test(accountPageValue.bodyText)
  ) {
    throw new Error(`Account sign-in page smoke failed: ${JSON.stringify(accountPageValue)}`)
  }
  const closeAccountAuth = await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => { const button = Array.from(document.querySelectorAll('button')).find((item) => /^(返回 Ola|后退|返回|Back(?: to Ola)?)$/i.test(item.textContent?.trim() ?? '')); if (!button) return false; button.click(); return true })()`,
    returnByValue: true
  })
  if (closeAccountAuth.result?.value !== true)
    throw new Error('Could not return from account sign-in')
  await sleep(350)

  const openConversation = await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => { const editor = document.querySelector('[role="textbox"][contenteditable="true"]'); if (!editor) return false; editor.focus(); return document.activeElement === editor })()`,
    returnByValue: true
  })
  if (openConversation.result?.value !== true) {
    throw new Error(
      'The home composer is not editable, so the translate flow cannot create its own conversation'
    )
  }
  await cdp(ws, 'Input.insertText', { text: startupPrompt })
  await waitFor(
    ws,
    `(() => { const button = document.querySelector('[data-tour="composer"] .composer-send') || document.querySelector('.composer-send'); return button && button.disabled === false })()`,
    'the composer send button to enable',
    10_000
  )
  const sendStartupPrompt = await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => { const button = document.querySelector('[data-tour="composer"] .composer-send') || document.querySelector('.composer-send'); if (!button || button.disabled) return false; button.click(); return true })()`,
    returnByValue: true
  })
  if (sendStartupPrompt.result?.value !== true) {
    throw new Error('Could not send the startup prompt through the composer')
  }
  // A template-backed prompt can ask to switch the execution mode before running.
  await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => { const button = [...document.querySelectorAll('button')].find((item) => item.textContent?.includes('切换并继续') || item.textContent?.includes('Switch and continue')); button?.click(); return Boolean(button) })()`,
    returnByValue: true
  })
  await waitFor(
    ws,
    `document.body?.innerText?.includes(${JSON.stringify(startupPrompt)})`,
    'the startup prompt to render as a user message'
  )
  const activeComposer = `[data-tour="composer"]`
  try {
    await waitFor(
      ws,
      `document.querySelector('${activeComposer} .composer-send .lucide-square')`,
      'stop as the primary action'
    )
    await cdp(ws, 'Runtime.evaluate', {
      expression: `document.querySelector('${activeComposer} [role="textbox"][contenteditable="true"]')?.focus()`
    })
    await cdp(ws, 'Input.insertText', { text: followupPrompt })
    // Workbench v2 shows only the stop button while a run is active; there is no separate
    // secondary send button. A follow-up is queued by pressing Enter in the composer, and
    // prompt optimization stays available while text is present.
    const optimizer = `document.querySelector('${activeComposer} button:has(.lucide-wand-2), ${activeComposer} button:has(.lucide-wand-sparkles)')`
    await waitFor(
      ws,
      `${optimizer}?.disabled === false`,
      'prompt optimization enabled during execution'
    )
    if (useRealDeepSeek) {
      await cdp(ws, 'Runtime.evaluate', { expression: `${optimizer}.click()` })
      await waitFor(
        ws,
        `[...document.querySelectorAll('[role="dialog"] button')].some((button) =>
        /^(使用此版本|Use This)$/.test(button.textContent.trim()))`,
        'DeepSeek optimization options during the active run',
        45_000
      )
      await cdp(ws, 'Runtime.evaluate', {
        expression: `[...document.querySelectorAll('[role="dialog"] button')].find((button) => /^(取消|Cancel)$/.test(button.textContent.trim()))?.click()`
      })
      await waitFor(
        ws,
        `!document.querySelector('[role="dialog"]')`,
        'optimization dialog to close'
      )
    }
    await cdp(ws, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    })
    await cdp(ws, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    })
    await waitFor(
      ws,
      `document.querySelector('${activeComposer} .composer-send .lucide-square') && document.body.innerText.includes(${JSON.stringify(followupPrompt)})`,
      'queued follow-up without stopping the current run'
    )
  } finally {
    releaseStartupReply?.()
  }
  await waitFor(
    ws,
    `document.body?.innerText?.includes(${JSON.stringify(startupReply)})`,
    'the fixture model response to render',
    45_000
  )
  await waitFor(
    ws,
    `document.querySelector('[data-testid="assistant-model-header"]') &&
      [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === ${JSON.stringify(modelName)})`,
    'the reply avatar and visible model name'
  )
  if (modelTranscript.length === 0) {
    throw new Error('The fixture provider never received a model request for the startup prompt')
  }
  if (useRealDeepSeek) {
    await waitFor(
      ws,
      `
      document.querySelectorAll('[data-testid="assistant-model-header"]').length >= 2 &&
      [...document.querySelectorAll('[data-message-content] [data-message-id]')].some((message) =>
        message.querySelector('[data-testid="assistant-model-header"]') &&
        message.textContent.includes(${JSON.stringify(startupReply)}) &&
        message.textContent.includes('第二轮通过。')) &&
      !document.querySelector('${activeComposer} .composer-send .lucide-square')`,
      'DeepSeek to complete the second turn with the previous reply in context',
      45_000
    )
  }
  await waitFor(
    ws,
    useRealDeepSeek
      ? `[...document.querySelectorAll('button[aria-label]')].some((button) =>
          /^(上下文占用：|Context usage: )/.test(button.getAttribute('aria-label')) &&
          /^(?:<1|[1-9]\\d*)%$/.test(button.textContent.trim()))`
      : `[...document.querySelectorAll('button[aria-label]')].some((button) =>
          /^(上下文占用：|Context usage: )30\\.0%/.test(button.getAttribute('aria-label')) &&
          button.textContent.trim() === '30')`,
    useRealDeepSeek
      ? 'a nonzero context reading from DeepSeek usage'
      : '24k out of an 80k compression budget'
  )
  await sleep(600)
  // The runtime status panel opens by default and floats over the top-right of the
  // conversation, which is exactly where the hover-revealed message toolbar lives.
  // Escape is the supported close gesture, so the flow below gets a deterministic UI.
  await pressEscape(ws)
  // The message toolbar only renders inside the scroll viewport; without this the
  // button sits at a negative y and the synthesized click lands on nothing.
  const moreButtonProbe = `(() => { const messages = Array.from(document.querySelectorAll('[class~="group/user"]')); const message = messages.find((item) => item.textContent?.trim()); const button = message?.querySelector('button[aria-label="显示更多"], button[aria-label="Show more"]'); if (!button) return null; const rect = button.getBoundingClientRect(); const x = rect.x + rect.width / 2; const y = rect.y + rect.height / 2; const hit = document.elementFromPoint(x, y); const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } }; return { x, y, buttonBox: box(button), buttonStyle: { position: getComputedStyle(button).position, zIndex: getComputedStyle(button).zIndex, opacity: getComputedStyle(button.closest('div[class*="opacity-0"]') ?? button).opacity }, scrollable: (message?.closest('[class*="overflow-y"]')?.scrollTop ?? -1).toFixed(0), hit: hit === button || button.contains(hit) ? 'trigger' : (hit?.getAttribute('aria-label') || hit?.className?.toString().slice(0, 60) || 'none'), hitBox: hit && hit !== button ? box(hit) : undefined, hitTag: hit?.tagName, hitParent: hit?.parentElement?.className?.toString().slice(0, 60) } })()`
  const scrollingProbe = `(() => { const messages = Array.from(document.querySelectorAll('[class~="group/user"]')); const message = messages.find((item) => item.textContent?.trim()); const button = message?.querySelector('button[aria-label="显示更多"], button[aria-label="Show more"]'); if (!button) return false; button.scrollIntoView({ block: 'center' }); return true })()`
  if (
    (await cdp(ws, 'Runtime.evaluate', { expression: scrollingProbe, returnByValue: true })).result
      ?.value !== true
  ) {
    const userMessageState = await cdp(ws, 'Runtime.evaluate', {
      expression: `Array.from(document.querySelectorAll('[class~="group/user"]')).map((item) => ({ text: item.textContent?.trim()?.slice(0, 100), buttons: Array.from(item.querySelectorAll('button')).map((button) => button.getAttribute('aria-label')) }))`,
      returnByValue: true
    })
    throw new Error(
      `Could not open the user-message actions for the translate flow: ${JSON.stringify(userMessageState.result?.value)}`
    )
  }
  // scrollIntoView does not commit in the same task, so the rect is only trustworthy
  // after the scroll has settled; clicking the pre-scroll point hits whatever was
  // under the viewport centre and the menu never opens.
  await sleep(300)
  const userMessageMenuPoint = (
    await cdp(ws, 'Runtime.evaluate', { expression: moreButtonProbe, returnByValue: true })
  ).result?.value
  if (!userMessageMenuPoint) {
    throw new Error('The user-message more button disappeared after scrolling')
  }
  if (userMessageMenuPoint.hit !== 'trigger') {
    throw new Error(
      `User-message more button is not clickable: ${JSON.stringify(userMessageMenuPoint)}`
    )
  }
  await clickAt(ws, userMessageMenuPoint.x, userMessageMenuPoint.y)
  await sleep(200)
  const sendToTranslate = await cdp(ws, 'Runtime.evaluate', {
    expression: `(() => { const item = Array.from(document.querySelectorAll('[role="menuitem"]')).find((candidate) => /^(翻译|Translate)$/.test(candidate.textContent?.trim() ?? '')); if (!item) return false; item.click(); return true })()`,
    returnByValue: true
  })
  if (sendToTranslate.result?.value !== true) {
    const menuState = await cdp(ws, 'Runtime.evaluate', {
      expression: `({ locale: document.documentElement.lang || navigator.language, menuRoots: document.querySelectorAll('[role="menu"]').length, items: Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim()?.slice(0, 40)), overlays: Array.from(document.querySelectorAll('[data-radix-popper-content-wrapper],[role="dialog"]')).length, hash: window.location.hash })`,
      returnByValue: true
    })
    throw new Error(
      `Could not open the translate page from a user message: ${JSON.stringify(menuState.result?.value)}`
    )
  }
  await sleep(500)
  const translatePage = await cdp(ws, 'Runtime.evaluate', {
    expression: `({ title: document.querySelector('.workspace-titlebar-surface')?.textContent?.trim() ?? '', bodyTextLength: document.body?.innerText?.length ?? 0, bodyText: document.body?.innerText ?? '' })`,
    returnByValue: true
  })
  const translatePageValue = translatePage.result?.value
  if (
    !translatePageValue ||
    !/(翻译|Translate)$/i.test(translatePageValue.title) ||
    translatePageValue.bodyTextLength < 80 ||
    /minified react error|出了点问题/i.test(translatePageValue.bodyText)
  ) {
    throw new Error(`Translate workflow smoke failed: ${JSON.stringify(translatePageValue)}`)
  }

  await cdp(ws, 'Runtime.evaluate', { expression: `window.location.hash = '#/usage'` })
  await sleep(250)
  await cdp(ws, 'Runtime.evaluate', { expression: `window.location.hash = '#/'` })
  await sleep(350)
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const transientNotice = await cdp(ws, 'Runtime.evaluate', {
      expression: `Array.from(document.querySelectorAll('[data-sonner-toast], [role="status"], [role="alert"]')).some((item) => /翻译页|translate page/i.test(item.textContent ?? ''))`,
      returnByValue: true
    })
    if (!transientNotice.result?.value) break
    await sleep(200)
  }

  const screenshot = await cdp(ws, 'Page.captureScreenshot', { format: 'png' })
  writeFileSync(screenshotPath, Buffer.from(screenshot.data, 'base64'))
  if (process.env.OLA_E2E_WORKBENCH_VISUAL === '1') {
    try {
      await captureWorkbench(ws)
    } catch (error) {
      throw new Error(`${error.message}; renderer errors: ${JSON.stringify(rendererErrors)}`, {
        cause: error
      })
    }
  }
  ws.close()

  const combinedLogs = `${stdout}\n${stderr}`
  const unexpectedRendererErrors = rendererErrors.filter((error) => {
    const value = typeof error === 'string' ? error : JSON.stringify(error)
    return (
      !value.includes('Electron sandboxed_renderer.bundle.js') &&
      !value.includes("Cannot destructure property 'preloadScripts'")
    )
  })
  if (unexpectedRendererErrors.length > 0) {
    throw new Error(`Renderer reported runtime errors: ${JSON.stringify(unexpectedRendererErrors)}`)
  }
  const forbidden = [
    /(?:^|\n).*No handler registered.*$/im,
    /(?:^|\n).*Uncaught(?:\s|:).*$/im,
    /(?:^|\n).*startup failed.*$/im,
    /(?:^|\n).*Native Worker.*$/im,
    /(?:^|\n).*Ola\.Native\.Worker.*$/im,
    /(?:^|\n).*codegraph-worker.*$/im,
    /(?:^|\n).*native-worker.*$/im
  ]
  const failures = forbidden.filter((pattern) => pattern.test(combinedLogs))
  if (failures.length > 0) {
    const matchingLines = combinedLogs
      .split('\n')
      .filter((line) =>
        /No handler registered|Uncaught|startup failed|Native Worker|codegraph-worker|native-worker/i.test(
          line
        )
      )
    throw new Error(
      `Electron startup log contains forbidden patterns: ${failures.join(', ')}\n${matchingLines.join('\n')}`
    )
  }

  // The window opens even when the runtime child never starts, so a forbidden
  // pattern list cannot prove isolation. Require the positive marker instead:
  // a misresolved or stale child bundle must turn this gate red.
  const isolatedReady = combinedLogs.match(/\[TsRuntime\] isolated runtime ready \(pid (\d+)\)/)
  if (!isolatedReady) {
    throw new Error(
      'Electron startup never reported an isolated runtime child; the utilityProcess path was not exercised'
    )
  }

  const logPath = join(evidenceDir, `electron-startup-${evidenceDate}.txt`)
  writeFileSync(logPath, combinedLogs)
  console.log(
    JSON.stringify(
      {
        passed: true,
        title: page.title,
        url: page.url,
        bodyTextLength: page.bodyTextLength,
        targetReadyMs,
        firstPaintMs,
        isolatedRuntimePid: Number(isolatedReady[1]),
        routeCount: routes.length,
        featureSurfaceCount: featureSurfaces.length,
        accountAuthChecked: true,
        translateFlowChecked: true,
        screenshotPath,
        logPath
      },
      null,
      2
    )
  )
}

try {
  await main()
} finally {
  child.kill('SIGTERM')
  await sleep(250)
  if (!child.killed) child.kill('SIGKILL')
  modelServer.closeAllConnections()
  modelServer.close()
}
