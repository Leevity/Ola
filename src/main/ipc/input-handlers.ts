import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  type ClickArgs,
  type ScrollArgs,
  type TypeArgs,
  desktopInputClick,
  desktopInputScroll,
  desktopInputType,
  isDesktopInputAvailable
} from '../remote/input-controller'
import { registerMessagePackHandler } from './messagepack-handler'

export const DESKTOP_INPUT_CLICK = 'desktop:input:click'
export const DESKTOP_INPUT_TYPE = 'desktop:input:type'
export const DESKTOP_INPUT_SCROLL = 'desktop:input:scroll'
export const DESKTOP_INPUT_STATUS = 'desktop:input:status'

function isTrustedDesktopIpcSender(event: IpcMainInvokeEvent): boolean {
  const ownerWindow = BrowserWindow.fromWebContents(event.sender)
  return (
    ownerWindow !== null &&
    !ownerWindow.isDestroyed() &&
    ownerWindow.webContents === event.sender &&
    event.senderFrame === event.sender.mainFrame
  )
}

const UNAUTHORIZED_DESKTOP_IPC_ERROR = 'Unauthorized desktop IPC sender'

export function registerInputHandlers(): void {
  registerMessagePackHandler<void>(DESKTOP_INPUT_STATUS, (_args, event) => {
    if (!isTrustedDesktopIpcSender(event)) {
      return { available: false, error: UNAUTHORIZED_DESKTOP_IPC_ERROR }
    }
    return isDesktopInputAvailable()
  })

  registerMessagePackHandler<ClickArgs>(DESKTOP_INPUT_CLICK, (args, event) => {
    if (!isTrustedDesktopIpcSender(event)) {
      return { success: false, error: UNAUTHORIZED_DESKTOP_IPC_ERROR }
    }
    return desktopInputClick(args, event.sender.id)
  })

  registerMessagePackHandler<TypeArgs>(DESKTOP_INPUT_TYPE, (args, event) => {
    if (!isTrustedDesktopIpcSender(event)) {
      return { success: false, error: UNAUTHORIZED_DESKTOP_IPC_ERROR }
    }
    return desktopInputType(args, event.sender.id)
  })

  registerMessagePackHandler<ScrollArgs>(DESKTOP_INPUT_SCROLL, (args, event) => {
    if (!isTrustedDesktopIpcSender(event)) {
      return { success: false, error: UNAUTHORIZED_DESKTOP_IPC_ERROR }
    }
    return desktopInputScroll(args, event.sender.id)
  })
}
