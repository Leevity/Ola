import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, safeStorage: {} }))

import { desktopMeshCapabilities } from '../../src/main/remote/mesh-node'

describe('desktop Mesh capabilities', () => {
  it('advertises the event inbox and interactive remote capabilities', () => {
    expect(desktopMeshCapabilities()).toEqual([
      { id: 'mesh.event.receive', risk: 'low', version: '1' },
      { id: 'task.execute', risk: 'high', version: '1' },
      { id: 'terminal.attach', risk: 'high', version: '1' },
      { id: 'acp.attach', risk: 'medium', version: '1' },
      { id: 'workspace.read', risk: 'medium', version: '1' }
    ])
  })

  it('marks task execution and terminal attachment as high risk', () => {
    const capabilities = desktopMeshCapabilities()
    expect(capabilities.find((capability) => capability.id === 'task.execute')?.risk).toBe('high')
    expect(capabilities.find((capability) => capability.id === 'terminal.attach')?.risk).toBe(
      'high'
    )
  })
})
