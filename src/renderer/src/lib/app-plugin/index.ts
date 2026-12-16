import { toolRegistry } from '@renderer/lib/agent/tool-registry'
import { useAppPluginStore } from '@renderer/stores/app-plugin-store'
import { imageGenerateTool } from './image-tool'
import {
  registerBrowserTool,
  unregisterBrowserTool,
  isBrowserToolRegistered
} from '../tools/browser-tool'
import { registerCodeGraphTool, unregisterCodeGraphTool } from '../tools/codegraph-tool'
import { agentBridge } from '../ipc/agent-bridge'
import { IMAGE_GENERATE_TOOL_NAME } from './types'

let imageToolRegistered = false
let codeGraphWasEnabled = false

export function registerImagePluginTools(): void {
  if (imageToolRegistered) return
  toolRegistry.register(imageGenerateTool, {
    namespace: 'plugin',
    owner: 'core',
    capability: { riskLevel: 'medium', projectScoped: true }
  })
  imageToolRegistered = true
}

export function unregisterImagePluginTools(): void {
  if (!imageToolRegistered) return
  toolRegistry.unregister(IMAGE_GENERATE_TOOL_NAME)
  imageToolRegistered = false
}

export function isAppPluginToolsRegistered(): boolean {
  return imageToolRegistered || isBrowserToolRegistered() || codeGraphWasEnabled
}

export function updateAppPluginToolRegistration(): void {
  const store = useAppPluginStore.getState()

  if (store.isImageToolAvailable()) {
    registerImagePluginTools()
  } else {
    unregisterImagePluginTools()
  }

  if (store.isBrowserToolAvailable()) {
    registerBrowserTool()
  } else {
    unregisterBrowserTool()
  }

  if (store.isCodeGraphToolAvailable()) {
    registerCodeGraphTool()
    codeGraphWasEnabled = true
  } else {
    unregisterCodeGraphTool()
    if (codeGraphWasEnabled) {
      codeGraphWasEnabled = false
      void agentBridge.stopCodeGraph().catch((error) => {
        console.warn('[CodeGraph] failed to stop the disabled TS service:', error)
      })
    }
  }
}
