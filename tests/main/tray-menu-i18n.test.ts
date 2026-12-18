import { describe, expect, it } from 'vitest'
import { resolveTrayMenuLabels } from '../../src/main/bootstrap/tray-and-lifecycle'

describe('resolveTrayMenuLabels', () => {
  it('returns Chinese labels for zh / zh-CN / zh_Hans', () => {
    for (const locale of ['zh', 'zh-CN', 'zh_Hans']) {
      const labels = resolveTrayMenuLabels(locale)
      expect(labels.showApp).toBe('显示主窗口')
      expect(labels.openRemoteWorkbench).toBe('打开远程工作台')
      expect(labels.showPetWindow).toBe('显示桌面宠物')
      expect(labels.exit).toBe('退出 Ola')
    }
  })

  it('returns English labels for en and unknown locales', () => {
    expect(resolveTrayMenuLabels('en').showApp).toBe('Show App')
    expect(resolveTrayMenuLabels('en-US').openRemoteWorkbench).toBe('Open Remote Workbench')
    expect(resolveTrayMenuLabels('xx').exit).toBe('Exit')
    expect(resolveTrayMenuLabels(undefined).showPetWindow).toBe('Show Pet Window')
  })
})
