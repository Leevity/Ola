import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { IPC } from '../../shared/ipc/contract'
import { getCachedModelsDevCatalog } from '../lib/model-catalog-sync'
import { listProjects } from '../db/projects-dao'
import { listUsageEvents } from '../db/usage-events-dao'
import {
  buildBillingStatement,
  assertBillingDateRange,
  renderBillingCsv,
  renderBillingHtml,
  type BillingStatement
} from '../db/usage-billing-service'
import { registerMessagePackHandler } from './messagepack-handler'
import { getRegisteredWindowWorkspace } from '../window-ipc'
import { assertBillingWorkspaceMatches } from './billing-workspace-policy'

interface BillingRequest {
  from: string
  to: string
  workspaceId?: string
  modelIds?: string[]
  projectIds?: string[]
}

function assertBillingWorkspace(request: BillingRequest, event: IpcMainInvokeEvent) {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window.isDestroyed() || window.webContents !== event.sender) {
    throw new Error('Billing window is unavailable')
  }
  assertBillingWorkspaceMatches(request?.workspaceId, getRegisteredWindowWorkspace(window))
  return window
}

async function createStatement(
  request: BillingRequest,
  event: IpcMainInvokeEvent
): Promise<BillingStatement> {
  assertBillingWorkspace(request, event)
  assertBillingDateRange(request)
  const from = Date.parse(`${request.from}T00:00:00.000Z`)
  const to = Date.parse(`${request.to}T23:59:59.999Z`)
  const rows: Awaited<ReturnType<typeof listUsageEvents>> = []
  const pageSize = 1_000
  const maxRows = 100_000
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const page = await listUsageEvents({
      from,
      to,
      workspaceId: request.workspaceId,
      limit: pageSize,
      offset
    })
    rows.push(...page)
    if (page.length < pageSize) break
  }
  if (rows.length === maxRows) {
    const overflow = await listUsageEvents({
      from,
      to,
      workspaceId: request.workspaceId,
      limit: 1,
      offset: maxRows
    })
    if (overflow.length) {
      throw new Error('Billing report exceeds 100,000 events; narrow the date range')
    }
  }
  const [catalog, projects] = await Promise.all([
    getCachedModelsDevCatalog(),
    listProjects(request.workspaceId).catch(() => [])
  ])
  const priceTable = Object.fromEntries(
    Object.entries(catalog).map(([id, model]) => [
      id,
      { inputPerM: model.inputPricePerMillion, outputPerM: model.outputPricePerMillion }
    ])
  )
  const projectNames = Object.fromEntries(
    projects.map((project) => [project.id, project.name]).filter(([, name]) => Boolean(name))
  )
  return buildBillingStatement(rows, request, priceTable, { ...request, projectNames })
}

export function registerBillingHandlers(): void {
  registerMessagePackHandler<BillingRequest>(IPC.BILLING_PREVIEW, createStatement)
  registerMessagePackHandler<BillingRequest>(IPC.BILLING_EXPORT_CSV, async (request, event) => {
    const window = assertBillingWorkspace(request, event)
    const statement = await createStatement(request, event)
    const result = await dialog.showSaveDialog(window, {
      defaultPath: `ola-usage-${request.from}-${request.to}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    await mkdir(dirname(result.filePath), { recursive: true })
    await writeFile(result.filePath, renderBillingCsv(statement), { encoding: 'utf8', mode: 0o600 })
    return { canceled: false, filePath: result.filePath }
  })
  registerMessagePackHandler<BillingRequest>(IPC.BILLING_EXPORT_HTML, async (request, event) => {
    const window = assertBillingWorkspace(request, event)
    const statement = await createStatement(request, event)
    const result = await dialog.showSaveDialog(window, {
      defaultPath: `ola-usage-${request.from}-${request.to}.html`,
      filters: [{ name: 'HTML', extensions: ['html'] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    await mkdir(dirname(result.filePath), { recursive: true })
    await writeFile(result.filePath, renderBillingHtml(statement), {
      encoding: 'utf8',
      mode: 0o600
    })
    return { canceled: false, filePath: result.filePath }
  })
}
