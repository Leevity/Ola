import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SmartDeviceAdapter } from '../../main/remote/rpc-dispatcher'
import type {
  RemoteSmartDeviceAction,
  RemoteSmartDeviceInvokeResult,
  RemoteSmartDeviceSummary
} from '../../shared/remote-terminal-protocol'

const SMART_DEVICES_FILE = 'smart-devices.json'

function createDemoXiaomiAc(): RemoteSmartDeviceSummary {
  return {
    id: 'xiaomi-ac-living',
    name: '客厅小米空调',
    kind: 'climate',
    room: '客厅',
    online: true,
    state: {
      power: 'off',
      mode: 'cool',
      targetTemp: 25,
      currentTemp: 26
    },
    actions: [
      { name: 'set_power', label: '电源开关', paramsSchema: { power: 'on | off' } },
      { name: 'set_temperature', label: '设定温度', paramsSchema: { temperature: '16..30' } },
      { name: 'set_mode', label: '切换模式', paramsSchema: { mode: 'cool | heat | dry | fan' } }
    ]
  }
}

async function listHomeAssistantDevices(
  baseUrl: string,
  token: string
): Promise<RemoteSmartDeviceSummary[]> {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/states`, {
    headers: { authorization: `Bearer ${token}` }
  })
  if (!res.ok) throw new Error(`Home Assistant /api/states failed (${res.status})`)
  const rows = (await res.json()) as Array<{
    entity_id?: string
    state?: string
    attributes?: Record<string, unknown>
  }>
  const supportedPrefixes = ['climate.', 'switch.', 'light.']
  return rows
    .filter(
      (row) =>
        typeof row.entity_id === 'string' &&
        supportedPrefixes.some((p) => row.entity_id!.startsWith(p))
    )
    .slice(0, 40)
    .map((row) => {
      const entityId = row.entity_id!
      const attrs = row.attributes ?? {}
      const kind = entityId.split('.')[0]
      const friendlyName = typeof attrs.friendly_name === 'string' ? attrs.friendly_name : entityId
      const actions: RemoteSmartDeviceAction[] =
        kind === 'climate'
          ? [
              { name: 'set_power', label: '电源开关', paramsSchema: { power: 'on | off' } },
              {
                name: 'set_temperature',
                label: '设定温度',
                paramsSchema: { temperature: '16..30' }
              },
              {
                name: 'set_mode',
                label: '切换模式',
                paramsSchema: { mode: 'cool | heat | dry | fan_only' }
              }
            ]
          : [{ name: 'set_power', label: '电源开关', paramsSchema: { power: 'on | off' } }]
      return {
        id: entityId,
        name: friendlyName,
        kind,
        online: row.state !== 'unavailable',
        state: {
          power: row.state === 'off' ? 'off' : 'on',
          rawState: row.state ?? 'unknown',
          ...(typeof attrs.temperature === 'number' ? { targetTemp: attrs.temperature } : {}),
          ...(typeof attrs.current_temperature === 'number'
            ? { currentTemp: attrs.current_temperature }
            : {}),
          ...(typeof attrs.hvac_mode === 'string' ? { mode: attrs.hvac_mode } : {})
        },
        actions
      }
    })
}

async function invokeHomeAssistant(
  baseUrl: string,
  token: string,
  targetId: string,
  action: string,
  params?: Record<string, unknown>
): Promise<RemoteSmartDeviceInvokeResult> {
  const domain = targetId.split('.')[0] || 'homeassistant'
  let service = ''
  const body: Record<string, unknown> = { entity_id: targetId }

  if (action === 'set_power') {
    const power = String(params?.power ?? '').toLowerCase()
    service = power === 'off' ? 'turn_off' : 'turn_on'
  } else if (action === 'set_temperature' && domain === 'climate') {
    service = 'set_temperature'
    body.temperature = Number(params?.temperature ?? 25)
  } else if (action === 'set_mode' && domain === 'climate') {
    service = 'set_hvac_mode'
    body.hvac_mode = String(params?.mode ?? 'cool')
  } else {
    throw new Error(`Unsupported Home Assistant action: ${action}`)
  }

  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/services/${domain}/${service}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new Error(`Home Assistant invoke failed (${res.status})`)
  const stateRes = await fetch(
    `${baseUrl.replace(/\/+$/, '')}/api/states/${encodeURIComponent(targetId)}`,
    {
      headers: { authorization: `Bearer ${token}` }
    }
  )
  const latest = stateRes.ok
    ? ((await stateRes.json()) as { state?: string; attributes?: Record<string, unknown> })
    : null
  return {
    targetId,
    action,
    ok: true,
    state: latest ? { rawState: latest.state, ...(latest.attributes ?? {}) } : undefined,
    message: `Executed ${domain}.${service} on ${targetId}`
  }
}

export function createSmartDeviceBridge(dataDirectory: string): SmartDeviceAdapter {
  const configPath = join(dataDirectory, SMART_DEVICES_FILE)
  const localDevices = new Map<string, RemoteSmartDeviceSummary>()

  const loadLocal = (): void => {
    localDevices.clear()
    if (existsSync(configPath)) {
      try {
        const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as RemoteSmartDeviceSummary[]
        if (Array.isArray(parsed)) {
          for (const d of parsed) {
            if (d && typeof d.id === 'string' && d.id.trim()) localDevices.set(d.id, d)
          }
        }
      } catch {
        // Ignore malformed smart-devices.json
      }
    }
    if (localDevices.size === 0 && process.env.OLA_SMART_HOME_DEMO === '1') {
      const demo = createDemoXiaomiAc()
      localDevices.set(demo.id, demo)
    }
  }

  const persistLocal = (): void => {
    try {
      mkdirSync(dataDirectory, { recursive: true })
      const tmp = `${configPath}.tmp`
      writeFileSync(tmp, JSON.stringify([...localDevices.values()], null, 2), 'utf8')
      renameSync(tmp, configPath)
    } catch {
      // Best-effort persistence for local bridge config
    }
  }

  loadLocal()

  const haConfig = (): { url: string; token: string } | null => {
    const url = process.env.OLA_HA_URL?.trim()
    const token = process.env.OLA_HA_TOKEN?.trim()
    return url && token ? { url, token } : null
  }

  return {
    list: async () => {
      const ha = haConfig()
      if (ha) return listHomeAssistantDevices(ha.url, ha.token)
      if (localDevices.size === 0) loadLocal()
      return [...localDevices.values()]
    },
    describe: async (targetId) => {
      const ha = haConfig()
      if (ha) {
        const list = await listHomeAssistantDevices(ha.url, ha.token)
        return list.find((d) => d.id === targetId)
      }
      if (localDevices.size === 0) loadLocal()
      return localDevices.get(targetId)
    },
    getState: async (targetId) => {
      const ha = haConfig()
      if (ha) {
        const list = await listHomeAssistantDevices(ha.url, ha.token)
        return list.find((d) => d.id === targetId)?.state
      }
      if (localDevices.size === 0) loadLocal()
      return localDevices.get(targetId)?.state
    },
    invoke: async (targetId, action, params) => {
      const ha = haConfig()
      if (ha) return invokeHomeAssistant(ha.url, ha.token, targetId, action, params)

      if (localDevices.size === 0) loadLocal()
      const device = localDevices.get(targetId)
      if (!device) {
        return { targetId, action, ok: false, message: `Smart device not found: ${targetId}` }
      }
      const nextState = { ...device.state }
      if (action === 'set_power') {
        const requested = String(params?.power ?? '').toLowerCase()
        nextState.power =
          requested === 'on' || requested === 'off'
            ? requested
            : nextState.power === 'on'
              ? 'off'
              : 'on'
      } else if (action === 'set_temperature') {
        const temp = Number(params?.temperature)
        if (!Number.isFinite(temp) || temp < 16 || temp > 30) {
          return {
            targetId,
            action,
            ok: false,
            state: device.state,
            message: 'Temperature must be between 16 and 30'
          }
        }
        nextState.targetTemp = Math.round(temp)
        nextState.power = 'on'
      } else if (action === 'set_mode') {
        const mode = String(params?.mode ?? '').trim()
        if (!mode) {
          return { targetId, action, ok: false, state: device.state, message: 'Mode is required' }
        }
        nextState.mode = mode
        nextState.power = 'on'
      } else {
        return {
          targetId,
          action,
          ok: false,
          state: device.state,
          message: `Unsupported action: ${action}`
        }
      }
      device.state = nextState
      if (existsSync(configPath) || process.env.OLA_SMART_HOME_DEMO === '1') {
        persistLocal()
      }
      return {
        targetId,
        action,
        ok: true,
        state: { ...device.state },
        message: `${device.name} ${action} ok`
      }
    }
  }
}
