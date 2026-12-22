;(() => {
  const HEX_SHA256_RE = /^[a-fA-F0-9]{64}$/

  function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  }

  function asText(value) {
    return typeof value === 'string' ? value.trim() : ''
  }

  function getBaseUrl(ctx) {
    const raw = asText(ctx && ctx.config ? ctx.config.endpoint : '')
    const base = raw.replace(/\/+$/, '')
    if (!base) {
      throw new Error('请先在插件设置中填写 ola-llm 服务地址（endpoint）。')
    }
    if (!/^https?:\/\/[^/\s]+/i.test(base)) {
      throw new Error('endpoint 必须是合法的 http:// 或 https:// 地址。')
    }
    return base
  }

  function buildHeaders(ctx, hasJsonBody) {
    const token = asText(ctx && ctx.config ? ctx.config.apiToken : '')
    if (!token) {
      throw new Error('请先在插件设置中填写 ola-llm API Token（apiToken）。')
    }
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json'
    }
    if (hasJsonBody) {
      headers['Content-Type'] = 'application/json'
    }
    return headers
  }

  async function hubFetch(ctx, method, apiPath, body) {
    if (!ctx || typeof ctx.fetch !== 'function') {
      throw new Error('宿主未提供 ctx.fetch，无法访问 ola-llm 服务。')
    }
    const base = getBaseUrl(ctx)
    const hasBody = body !== undefined && body !== null
    const request = {
      method,
      url: base + apiPath,
      headers: buildHeaders(ctx, hasBody)
    }
    if (hasBody) {
      request.body = JSON.stringify(body)
    }
    const response = await ctx.fetch(request)
    let payload = null
    if (response && response.json !== undefined) {
      payload = response.json
    } else if (response && typeof response.text === 'string' && response.text.trim()) {
      try {
        payload = JSON.parse(response.text)
      } catch {
        payload = { raw: response.text }
      }
    }
    if (!response || !response.ok || (isRecord(payload) && payload.ok === false)) {
      const status = response ? response.status : 'unknown'
      const detail =
        isRecord(payload) && (payload.message || payload.detail || payload.error)
          ? String(payload.message || payload.detail || payload.error)
          : response && response.statusText
            ? response.statusText
            : '请求失败'
      throw new Error('ola-llm API 错误（HTTP ' + status + '）：' + detail)
    }
    if (
      isRecord(payload) &&
      payload.ok === true &&
      Object.prototype.hasOwnProperty.call(payload, 'data')
    ) {
      return payload.data
    }
    return payload
  }

  function buildLocalLlmManifest(
    modelId,
    mode,
    serveInfo,
    requestedContextLength,
    skipChatParsing
  ) {
    const info = isRecord(serveInfo) ? serveInfo : {}
    const sha256 = asText(info.sha256)
    const endpoint = asText(info.endpoint || info.openai_base_url || info.baseUrl)
    const filePath = asText(info.model_path || info.file_path || info.filePath || info.gguf_path)
    const contextLength =
      typeof info.context_length === 'number'
        ? info.context_length
        : typeof requestedContextLength === 'number'
          ? requestedContextLength
          : 4096

    const manifest = {
      schemaVersion: 1,
      id: asText(info.model_id || info.modelId) || modelId,
      displayName: asText(info.display_name || info.displayName) || modelId,
      mode,
      tier: 'custom',
      quant: asText(info.quant) || 'custom',
      contextLength,
      skipChatParsing: skipChatParsing !== false
    }
    if (filePath) manifest.filePath = filePath
    if (endpoint) manifest.endpoint = endpoint
    const apiKey = asText(info.api_key || info.apiKey)
    // Never expose the llama-server bearer token in model/renderer-facing manifests.
    manifest.hasApiKey = Boolean(apiKey)
    if (sha256 && HEX_SHA256_RE.test(sha256)) manifest.sha256 = sha256.toLowerCase()
    if (typeof info.size_bytes === 'number') manifest.sizeBytes = info.size_bytes
    if (mode === 'local') {
      manifest.bindHint = {
        ipcChannel: 'local-llm:import-gguf',
        targetDir: '~/.ola/models/'
      }
    } else {
      manifest.bindHint = {
        providerProtocol: 'openai-compatible',
        endpoint: endpoint || null
      }
    }
    return manifest
  }

  function sanitizeServeInfo(serveInfo) {
    if (!isRecord(serveInfo)) return {}
    const safe = {}
    for (const [key, value] of Object.entries(serveInfo)) {
      if (key === 'api_key' || key === 'apiKey') continue
      safe[key] = value
    }
    return safe
  }

  async function stageEndpointCredential(ctx, endpoint, modelId, apiKey) {
    if (!apiKey || !endpoint) return false
    const bridge = ctx && ctx.host ? ctx.host.localLlm : null
    if (!bridge || typeof bridge.stageHubEndpointCredential !== 'function') return false
    const result = await bridge.stageHubEndpointCredential({
      endpoint,
      modelId,
      apiKey
    })
    return Boolean(result && result.hasApiKey)
  }

  async function localHubServeModel(input, ctx) {
    const params = isRecord(input) ? input : {}
    const modelId = asText(params.modelId)
    if (!modelId) {
      throw new Error('缺少必填参数：modelId')
    }
    const mode = asText(params.mode).toLowerCase() || 'local'
    if (mode !== 'local' && mode !== 'remote') {
      throw new Error('不支持的 mode：' + mode + '（允许：local, remote）')
    }
    const contextLength =
      typeof params.contextLength === 'number' &&
      Number.isInteger(params.contextLength) &&
      params.contextLength > 0
        ? params.contextLength
        : 4096
    const skipChatParsing = params.skipChatParsing !== false

    const body = {
      model_id: modelId,
      ctx_size: contextLength
    }
    if (asText(params.host)) body.host = asText(params.host)
    if (typeof params.port === 'number' && Number.isInteger(params.port) && params.port > 0) {
      body.port = params.port
    }

    const data = await hubFetch(ctx, 'POST', '/api/v1/serve/start', body)
    const info = isRecord(data) ? data : {}
    const endpoint = asText(info.endpoint || info.openai_base_url || info.baseUrl)
    const apiKey = asText(info.api_key || info.apiKey)
    const localLlmManifest = buildLocalLlmManifest(
      modelId,
      mode,
      info,
      contextLength,
      skipChatParsing
    )
    if (apiKey && endpoint) {
      await stageEndpointCredential(ctx, endpoint, localLlmManifest.id, apiKey)
    }
    if (ctx && ctx.storage && typeof ctx.storage.set === 'function') {
      await ctx.storage.set('last_served_model_id', localLlmManifest.id)
    }

    const modeHint =
      mode === 'local'
        ? '可导入 Ola ~/.ola/models/ 并通过 local-llm:import-gguf 注册。'
        : '已返回内网 OpenAI-compatible 端点，可接入 Ola 本地 Provider。'

    return {
      text: '已启动模型推理：' + localLlmManifest.id + '（mode=' + mode + '）。' + modeHint,
      data: {
        serve: sanitizeServeInfo(info),
        localLlmManifest
      },
      ui: {
        kind: 'card',
        title: '本地模型推理已就绪',
        body:
          localLlmManifest.id +
          ' | mode=' +
          mode +
          (localLlmManifest.endpoint ? ' | ' + localLlmManifest.endpoint : '')
      }
    }
  }

  async function localHubStopModel(input, ctx) {
    const params = isRecord(input) ? input : {}
    let modelId = asText(params.modelId)
    if (!modelId && ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      modelId = asText(await ctx.storage.get('last_served_model_id'))
    }
    const body = modelId ? { model_id: modelId } : {}
    const data = await hubFetch(ctx, 'POST', '/api/v1/serve/stop', body)
    if (ctx && ctx.storage && typeof ctx.storage.delete === 'function') {
      await ctx.storage.delete('last_served_model_id')
    }
    return {
      text: '已停止本地推理模型' + (modelId ? '：' + modelId : '') + '，显存/内存已释放。',
      data: isRecord(data) ? data : { stopped: true, modelId: modelId || null },
      ui: {
        kind: 'card',
        title: '本地模型已停止',
        body: (modelId || '当前运行模型') + ' 已停止并释放资源。'
      }
    }
  }

  const root = (globalThis.olaExtension = globalThis.olaExtension || {})
  root.handlers = root.handlers || {}
  root.handlers.localHubServeModel = localHubServeModel
  root.handlers.localHubStopModel = localHubStopModel
})()
