export type FeatureModuleCategory = 'peripheral' | 'diagnostic' | 'integration'

export type FeatureModuleStatus = 'pending' | 'active' | 'disabled' | 'failed' | 'disposed'

export interface MainFeatureModule {
  id: string
  category: FeatureModuleCategory
  enabledByDefault?: boolean
  register: () => void | Promise<void>
  dispose?: () => void | Promise<void>
}

export interface FeatureModuleState {
  id: string
  category: FeatureModuleCategory
  status: FeatureModuleStatus
  error?: string
}

/**
 * A15 — Unified lifecycle registry for peripheral Main-process feature modules.
 * Isolates peripheral module initialization/disposal from core Main startup
 * while preserving 100% IPC channel compatibility.
 */
export class FeatureModuleRegistry {
  private readonly modules = new Map<string, MainFeatureModule>()
  private readonly states = new Map<string, FeatureModuleState>()

  register(module: MainFeatureModule): this {
    if (!module.id.trim()) {
      throw new Error('Feature module id must be non-empty')
    }
    if (this.modules.has(module.id)) {
      throw new Error(`Feature module already registered: ${module.id}`)
    }
    this.modules.set(module.id, module)
    this.states.set(module.id, {
      id: module.id,
      category: module.category,
      status: 'pending'
    })
    return this
  }

  /**
   * Synchronously activates all enabled modules. Any module that throws is
   * isolated as `failed` so a peripheral module cannot crash core startup.
   */
  activateAllSync(options?: {
    disabledIds?: ReadonlySet<string>
    onError?: (moduleId: string, error: unknown) => void
  }): FeatureModuleState[] {
    const disabled = options?.disabledIds
    for (const [id, mod] of this.modules.entries()) {
      const enabled = mod.enabledByDefault !== false && !disabled?.has(id)
      if (!enabled) {
        this.states.set(id, { id, category: mod.category, status: 'disabled' })
        continue
      }
      try {
        const maybePromise = mod.register()
        if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
          void (maybePromise as Promise<void>).catch((err) => {
            this.states.set(id, {
              id,
              category: mod.category,
              status: 'failed',
              error: err instanceof Error ? err.message : String(err)
            })
            options?.onError?.(id, err)
          })
        }
        this.states.set(id, { id, category: mod.category, status: 'active' })
      } catch (err) {
        this.states.set(id, {
          id,
          category: mod.category,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err)
        })
        options?.onError?.(id, err)
      }
    }
    return this.listStatus()
  }

  disposeAllSync(onError?: (moduleId: string, error: unknown) => void): void {
    const ids = Array.from(this.modules.keys()).reverse()
    for (const id of ids) {
      const state = this.states.get(id)
      const mod = this.modules.get(id)
      if (state?.status !== 'active') continue
      this.states.set(id, { id, category: mod?.category ?? state.category, status: 'disposed' })
      if (!mod?.dispose) continue
      try {
        const maybePromise = mod.dispose()
        if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
          void (maybePromise as Promise<void>).catch((err) => onError?.(id, err))
        }
      } catch (err) {
        onError?.(id, err)
      }
    }
  }

  listStatus(): FeatureModuleState[] {
    return Array.from(this.states.values()).map((s) => ({ ...s }))
  }
}
