import { describe, expect, it, vi } from 'vitest'
import { FeatureModuleRegistry } from '../../src/main/extensions/feature-module-registry'

describe('FeatureModuleRegistry (A15/A16)', () => {
  it('activates enabled modules, skips disabled ones, and isolates startup errors', () => {
    const calls: string[] = []
    const onError = vi.fn()
    const registry = new FeatureModuleRegistry()

    registry
      .register({
        id: 'wiki',
        category: 'peripheral',
        register: () => {
          calls.push('wiki:register')
        },
        dispose: () => {
          calls.push('wiki:dispose')
        }
      })
      .register({
        id: 'broken-module',
        category: 'peripheral',
        register: () => {
          throw new Error('boom')
        }
      })
      .register({
        id: 'opt-out',
        category: 'peripheral',
        register: () => {
          calls.push('opt-out:register')
        }
      })

    const statuses = registry.activateAllSync({
      disabledIds: new Set(['opt-out']),
      onError
    })

    expect(calls).toEqual(['wiki:register'])
    expect(onError).toHaveBeenCalledTimes(1)
    expect(statuses.find((s) => s.id === 'wiki')?.status).toBe('active')
    expect(statuses.find((s) => s.id === 'broken-module')?.status).toBe('failed')
    expect(statuses.find((s) => s.id === 'opt-out')?.status).toBe('disabled')

    registry.disposeAllSync()
    expect(calls).toEqual(['wiki:register', 'wiki:dispose'])
  })

  it('rejects duplicate module ids', () => {
    const registry = new FeatureModuleRegistry()
    registry.register({ id: 'cron', category: 'peripheral', register: () => {} })
    expect(() =>
      registry.register({ id: 'cron', category: 'peripheral', register: () => {} })
    ).toThrow(/already registered/)
  })
})
