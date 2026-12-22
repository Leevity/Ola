/**
 * Live Electron Main-process adapter for `ExtensionHostBridge`.
 *
 * Bridges sandboxed JS extensions (such as `ola-job-apply`) to Ola's real host
 * subsystems under strict capability & security boundaries:
 * - Credentials: reads only sanitized refs from `secret-vault.ts`; plaintext
 *   passwords never leave Main and are only injected into an active, registered
 *   HTTPS browser guest whose domain matches both the credential and target.
 * - Built-in Browser: operates on the active registered browser guest webview.
 * - Freefall GUI: delegates to `DesktopEngineService` (`openTarget`, `observe`, `act`).
 * - Notifications: delegates to `showSystemNotification`.
 */

import { app, BrowserWindow, webContents, type WebContents } from 'electron'
import { getRegisteredBrowserGuest } from '../browser/browser-service'
import { recordCredentialAudit } from '../credentials/credential-audit'
import {
  getCredentialRef,
  getPlaintextPassword,
  listCredentials,
  touchCredential
} from '../credentials/secret-vault'
import { getDesktopEngineService } from '../desktop-engine/engine'
import type {
  CredentialsProviderDeps,
  ExecutorInterceptionResult,
  ExtensionHostBridgeDeps,
  SingleExecutorAdapter
} from './extension-host-bridge'

function findActiveBrowserGuest(tabId?: string): WebContents | null {
  if (!app.isReady()) return null
  if (tabId) {
    const numericId = Number(tabId)
    if (Number.isInteger(numericId) && numericId > 0) {
      const candidate = webContents.fromId(numericId)
      if (candidate && !candidate.isDestroyed() && candidate.getType() === 'webview') {
        const hostId = candidate.hostWebContents?.id
        if (
          hostId &&
          getRegisteredBrowserGuest({ hostWebContentsId: hostId, guestWebContentsId: candidate.id })
        ) {
          return candidate
        }
      }
    }
  }

  const focusedWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const preferredHostId = focusedWindow?.webContents.id
  const allGuests = webContents
    .getAllWebContents()
    .filter((wc) => !wc.isDestroyed() && wc.getType() === 'webview')

  for (const guest of allGuests) {
    const hostId = guest.hostWebContents?.id
    if (!hostId) continue
    if (preferredHostId && hostId !== preferredHostId) continue
    if (getRegisteredBrowserGuest({ hostWebContentsId: hostId, guestWebContentsId: guest.id })) {
      return guest
    }
  }
  for (const guest of allGuests) {
    const hostId = guest.hostWebContents?.id
    if (
      hostId &&
      getRegisteredBrowserGuest({ hostWebContentsId: hostId, guestWebContentsId: guest.id })
    ) {
      return guest
    }
  }
  return null
}

function createLiveCredentialsProvider(): CredentialsProviderDeps {
  return {
    async listRaw(filter) {
      const refs = listCredentials({ domain: filter?.domain })
      return refs.map((ref) => ({
        id: ref.id,
        label: ref.notes?.trim() || ref.domain,
        domain: ref.domain,
        ...(ref.usernameHint ? { usernameHint: ref.usernameHint } : {})
      }))
    },

    async getCredentialById(credentialId) {
      const ref = getCredentialRef(credentialId)
      if (!ref) return null
      return {
        id: ref.id,
        domain: ref.domain,
        ...(ref.usernameHint ? { username: ref.usernameHint } : {})
      }
    },

    async getActivePageDomain(tabId) {
      const guest = findActiveBrowserGuest(tabId)
      if (!guest) return null
      try {
        const parsed = new URL(guest.getURL())
        return parsed.hostname.toLowerCase()
      } catch {
        return null
      }
    },

    async injectPasswordIntoPage(params) {
      const guest = findActiveBrowserGuest(params.tabId)
      if (!guest) return false
      const ref = getCredentialRef(params.credentialId)
      const password = getPlaintextPassword(params.credentialId)
      if (!ref || !password) {
        recordCredentialAudit({
          action: 'inject',
          credentialId: params.credentialId,
          domain: ref?.domain,
          actor: 'agent',
          success: false,
          error: 'password unavailable'
        })
        return false
      }

      let currentUrl: URL
      try {
        currentUrl = new URL(guest.getURL())
      } catch {
        return false
      }
      if (currentUrl.protocol !== 'https:') {
        recordCredentialAudit({
          action: 'inject',
          credentialId: params.credentialId,
          domain: ref.domain,
          actor: 'agent',
          success: false,
          error: 'non-https target denied'
        })
        return false
      }

      const selector = params.selector?.trim() || "input[type='password']"
      touchCredential(params.credentialId)
      const script = `(function(sel, val, expectedUrl){
        if (location.href !== expectedUrl) return 'navigation_changed';
        var el = document.querySelector(sel);
        if (!el) return 'no_element';
        var proto = HTMLInputElement.prototype;
        var setter = Object.getOwnPropertyDescriptor(proto, 'value');
        if (setter && setter.set) setter.set.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return 'ok';
      })(${JSON.stringify(selector)}, ${JSON.stringify(password)}, ${JSON.stringify(currentUrl.toString())})`

      try {
        const result = (await guest.executeJavaScript(script)) as string
        const ok = result === 'ok'
        recordCredentialAudit({
          action: 'inject',
          credentialId: params.credentialId,
          domain: ref.domain,
          actor: 'agent',
          success: ok,
          ...(ok ? {} : { error: result })
        })
        return ok
      } catch (err) {
        recordCredentialAudit({
          action: 'inject',
          credentialId: params.credentialId,
          domain: ref.domain,
          actor: 'agent',
          success: false,
          error: err instanceof Error ? err.message : String(err)
        })
        return false
      }
    }
  }
}

function createLiveBrowserExecutor(): SingleExecutorAdapter {
  const requireGuest = (): WebContents => {
    const guest = findActiveBrowserGuest()
    if (!guest) {
      throw new Error(
        'No active built-in browser tab is open. Open the Ola Browser panel first or switch executor to Freefall.'
      )
    }
    return guest
  }

  return {
    async openUrl({ url }) {
      const guest = requireGuest()
      await guest.loadURL(url)
      return { ok: true, url: guest.getURL() || url, tabId: String(guest.id) }
    },

    async probeAnchors({ url, selectors = {}, loginCheck }) {
      const guest = requireGuest()
      if (url && guest.getURL() !== url) {
        await guest.loadURL(url)
      }
      const script = `(function(sels, loginCfg){
        function findFirst(list) {
          if (!Array.isArray(list)) return null;
          for (var i = 0; i < list.length; i++) {
            try {
              if (document.querySelector(list[i])) return list[i];
            } catch (e) {}
          }
          return null;
        }
        var matched = {};
        var missing = [];
        for (var key in sels) {
          var hit = findFirst(sels[key]);
          matched[key] = hit;
          if (!hit) missing.push(key);
        }
        var loggedIn = Boolean(loginCfg && findFirst(loginCfg.loggedInSelectors));
        var loginRequired = Boolean(loginCfg && findFirst(loginCfg.loginRequiredSelectors));
        return { matched: matched, missing: missing, loggedIn: loggedIn, loginRequired: loginRequired };
      })(${JSON.stringify(selectors)}, ${JSON.stringify(loginCheck ?? null)})`

      const res = (await guest.executeJavaScript(script)) as {
        matched: Record<string, string | null>
        missing: string[]
        loggedIn: boolean
        loginRequired: boolean
      }
      return {
        ok: res.missing.length === 0,
        url: guest.getURL() || url,
        loggedIn: res.loggedIn,
        loginRequired: res.loginRequired,
        matchedAnchors: res.matched,
        missingAnchors: res.missing
      }
    },

    async captureSnapshot({ includeDomSummary = true, includeScreenshot = false }) {
      const guest = requireGuest()
      let title = ''
      let domSummary: string | undefined
      if (includeDomSummary) {
        const info = (await guest.executeJavaScript(`(function(){
          var buttons = Array.from(document.querySelectorAll('button,a,input[type=submit]')).slice(0, 30)
            .map(function(el){ return (el.tagName + ':' + (el.innerText || el.value || el.getAttribute('aria-label') || '').trim()).slice(0, 80); });
          var inputs = Array.from(document.querySelectorAll('input,textarea,select')).slice(0, 30)
            .map(function(el){ return (el.tagName + '[' + (el.name || el.type || '') + ']').slice(0, 60); });
          return { title: document.title || '', summary: JSON.stringify({ buttons: buttons, inputs: inputs }) };
        })()`)) as { title: string; summary: string }
        title = info.title
        domSummary = info.summary
      }
      let screenshotBase64: string | undefined
      if (includeScreenshot) {
        const img = await guest.capturePage()
        screenshotBase64 = img.toPNG().toString('base64')
      }
      return {
        url: guest.getURL(),
        title,
        ...(domSummary ? { domSummary } : {}),
        ...(screenshotBase64 ? { screenshotBase64 } : {})
      }
    },

    async fillFields({ fields }) {
      const guest = requireGuest()
      const script = `(function(items){
        var filled = 0;
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          var el = null;
          if (item.selector) {
            try { el = document.querySelector(item.selector); } catch (e) {}
          }
          if (!el && item.label) {
            var inputs = Array.from(document.querySelectorAll('input,textarea'));
            el = inputs.find(function(n){
              var txt = ((n.placeholder || '') + ' ' + (n.getAttribute('aria-label') || '') + ' ' + (n.name || '')).toLowerCase();
              return txt.indexOf(String(item.label).toLowerCase()) !== -1;
            }) || null;
          }
          if (!el) continue;
          var tag = el.tagName ? el.tagName.toLowerCase() : '';
          var proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          var setter = Object.getOwnPropertyDescriptor(proto, 'value');
          if (setter && setter.set) setter.set.call(el, String(item.value));
          else el.value = String(item.value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          filled += 1;
        }
        return filled;
      })(${JSON.stringify(fields)})`
      const filledCount = (await guest.executeJavaScript(script)) as number
      return { ok: true, filledCount }
    },

    async click({ selector }) {
      const guest = requireGuest()
      if (!selector) return { ok: false }
      const ok = (await guest.executeJavaScript(`(function(sel){
        try {
          var el = document.querySelector(sel);
          if (!el) return false;
          el.click();
          return true;
        } catch (e) { return false; }
      })(${JSON.stringify(selector)})`)) as boolean
      return { ok }
    },

    async detectInterception(): Promise<ExecutorInterceptionResult> {
      const guest = requireGuest()
      const text = (await guest.executeJavaScript(
        `(document.body && document.body.innerText ? document.body.innerText.slice(0, 4000) : '')`
      )) as string
      if (/滑块|拖动验证|图形验证|captcha/i.test(text)) {
        return { detected: true, kind: 'captcha', detail: 'Detected captcha challenge on page' }
      }
      if (/短信验证|手机验证码|otp/i.test(text)) {
        return { detected: true, kind: 'sms_otp', detail: 'Detected SMS verification prompt' }
      }
      if (/微信扫码|扫码登录|二维码登录/i.test(text)) {
        return { detected: true, kind: 'qr_login', detail: 'Detected QR code login prompt' }
      }
      return { detected: false }
    }
  }
}

function createLiveFreefallExecutor(): SingleExecutorAdapter {
  return {
    async openUrl({ url }) {
      const res = await getDesktopEngineService().openTarget(url)
      return { ok: res.ok, url }
    },

    async probeAnchors({ url }) {
      const obs = await getDesktopEngineService().observe({ includeFrame: false })
      const activeApp = obs.ok ? (obs.frontmostApp ?? null) : null
      const matchedAnchors: Record<string, string | null> = activeApp ? { desktop: activeApp } : {}
      return {
        ok: obs.ok,
        url,
        loggedIn: obs.ok,
        loginRequired: false,
        matchedAnchors,
        missingAnchors: obs.ok ? [] : ['desktop_observation'],
        ...(obs.ok ? {} : { error: obs.error ?? 'Freefall observation unavailable' })
      }
    },

    async captureSnapshot({ includeScreenshot = true }) {
      const obs = await getDesktopEngineService().observe({ includeFrame: includeScreenshot })
      const axText = (obs.elements ?? [])
        .slice(0, 60)
        .map((el) => [el.role, el.title, el.value].filter(Boolean).join(':'))
        .filter(Boolean)
        .join(' | ')
      return {
        url: obs.frontmostApp ?? 'desktop://active',
        title: obs.targetApp ?? obs.frontmostApp ?? '',
        ...(axText ? { domSummary: axText.slice(0, 4000) } : {}),
        ...(obs.frame?.jpegBase64 ? { screenshotBase64: obs.frame.jpegBase64 } : {})
      }
    },

    async fillFields({ fields }) {
      let filledCount = 0
      const engine = getDesktopEngineService()
      for (const field of fields) {
        const res = await engine.act([{ kind: 'type_text', text: field.value }])
        if (res.ok) filledCount += 1
      }
      return { ok: filledCount > 0 || fields.length === 0, filledCount }
    },

    async click() {
      const res = await getDesktopEngineService().act([{ kind: 'press_key', keys: ['Return'] }])
      return { ok: res.ok }
    },

    async detectInterception(): Promise<ExecutorInterceptionResult> {
      const obs = await getDesktopEngineService().observe({ includeFrame: false })
      const text = (obs.elements ?? [])
        .map((el) => [el.title, el.value].filter(Boolean).join(' '))
        .join(' ')
      if (/滑块|验证码|captcha/i.test(text)) {
        return { detected: true, kind: 'captcha', detail: 'Detected captcha in desktop window' }
      }
      if (/扫码登录|二维码/i.test(text)) {
        return { detected: true, kind: 'qr_login', detail: 'Detected QR login in desktop window' }
      }
      return { detected: false }
    }
  }
}

export function createLiveExtensionHostBridgeDeps(): Omit<
  ExtensionHostBridgeDeps,
  'grantedCapabilities' | 'filesBridge'
> {
  return {
    credentialsProvider: createLiveCredentialsProvider(),
    browserExecutor: createLiveBrowserExecutor(),
    freefallExecutor: createLiveFreefallExecutor(),
    notifier: async ({ title, body }) => {
      const { showSystemNotification } = await import('../ipc/notify-handlers')
      const status = await showSystemNotification(title, body)
      return { delivered: status === 'shown' }
    }
  }
}
