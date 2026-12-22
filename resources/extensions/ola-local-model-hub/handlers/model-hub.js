;(() => {
  const VALID_SOURCES = ['modelscope', 'hf-mirror', 'huggingface']
  const VALID_KINDS = ['all', 'base_hf', 'gguf']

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

  function assertSafeSegment(value, label) {
    const text = asText(value)
    if (!text) {
      throw new Error('缺少必填参数：' + label)
    }
    if (text.includes('..') || text.includes('\0') || /[\\]/.test(text)) {
      throw new Error('非法参数值：' + label)
    }
    return encodeURIComponent(text)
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

  function normalizeModelSource(raw, fallback) {
    const candidate = asText(raw).toLowerCase() || asText(fallback).toLowerCase() || 'modelscope'
    if (!VALID_SOURCES.includes(candidate)) {
      throw new Error(
        '不支持的 modelSource：' + candidate + '（允许：' + VALID_SOURCES.join(', ') + '）'
      )
    }
    return candidate
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '-'
    if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
    if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB'
    return Math.round(bytes) + ' B'
  }

  async function localHubHealth(_input, ctx) {
    const data = await hubFetch(ctx, 'GET', '/api/v1/health')
    const info = isRecord(data) ? data : {}
    const status = asText(info.status) || 'ok'
    const activeModel = asText(info.active_model || info.activeModel) || '无'
    const diskFree = formatBytes(info.disk_free_bytes ?? info.diskFreeBytes)
    return {
      text:
        'ola-llm 服务状态：' + status + '，当前模型：' + activeModel + '，可用磁盘：' + diskFree,
      data: info,
      ui: {
        kind: 'card',
        title: 'ola-llm Health',
        body: '状态 ' + status + ' | 当前模型 ' + activeModel + ' | 磁盘可用 ' + diskFree
      }
    }
  }

  async function localHubListModels(input, ctx) {
    const params = isRecord(input) ? input : {}
    const kind = asText(params.kind).toLowerCase() || 'all'
    if (!VALID_KINDS.includes(kind)) {
      throw new Error('不支持的模型过滤类型：' + kind + '（允许：all, base_hf, gguf）')
    }
    const search = asText(params.search)
    const query = []
    if (kind !== 'all') query.push('kind=' + encodeURIComponent(kind))
    if (search) query.push('search=' + encodeURIComponent(search))
    const suffix = query.length ? '?' + query.join('&') : ''
    const data = await hubFetch(ctx, 'GET', '/api/v1/models' + suffix)
    const rawModels =
      isRecord(data) && Array.isArray(data.models) ? data.models : Array.isArray(data) ? data : []
    const models = rawModels.map((item) => {
      const m = isRecord(item) ? item : {}
      return {
        id: asText(m.id || m.model_id || m.modelId),
        name: asText(m.name || m.displayName || m.id),
        kind: asText(m.kind) || 'gguf',
        quant: asText(m.quant) || '-',
        sizeBytes: typeof m.size_bytes === 'number' ? m.size_bytes : m.sizeBytes,
        sha256: asText(m.sha256),
        source: asText(m.source) || '-',
        status: asText(m.status) || 'ready'
      }
    })
    const summary = isRecord(data) ? data : {}
    return {
      text: '本地模型库共 ' + models.length + ' 个模型。',
      data: {
        models,
        total: models.length,
        diskFreeBytes: summary.disk_free_bytes ?? summary.diskFreeBytes,
        vramTotalBytes: summary.vram_total_bytes ?? summary.vramTotalBytes,
        vramFreeBytes: summary.vram_free_bytes ?? summary.vramFreeBytes
      },
      ui: {
        kind: 'card',
        renderer: 'model_library',
        props: {
          title: '本地模型库',
          models,
          diskFreeBytes: summary.disk_free_bytes ?? summary.diskFreeBytes,
          vramFreeBytes: summary.vram_free_bytes ?? summary.vramFreeBytes,
          vramTotalBytes: summary.vram_total_bytes ?? summary.vramTotalBytes
        }
      }
    }
  }

  async function localHubPullModel(input, ctx) {
    const params = isRecord(input) ? input : {}
    const modelId = asText(params.modelId)
    if (!modelId) {
      throw new Error('缺少必填参数：modelId')
    }
    const url = asText(params.url)
    if (url && !/^https?:\/\//i.test(url)) {
      throw new Error('模型直链 url 必须以 http:// 或 https:// 开头。')
    }
    const source = normalizeModelSource(
      params.source,
      ctx && ctx.config ? ctx.config.modelSource : ''
    )
    const inferredKind =
      asText(params.kind) ||
      (modelId.toLowerCase().endsWith('.gguf') || url.toLowerCase().endsWith('.gguf')
        ? 'gguf'
        : 'base_hf')
    if (inferredKind !== 'base_hf' && inferredKind !== 'gguf') {
      throw new Error('不支持的模型类型 kind：' + inferredKind + '（允许：base_hf, gguf）')
    }
    const body = url
      ? {
          source: 'url',
          model: url,
          name: modelId
        }
      : {
          source,
          model: modelId,
          name: modelId
        }
    if (asText(params.quant)) body.filename = asText(params.quant)

    const data = await hubFetch(ctx, 'POST', '/api/v1/models/pull', body)
    const info = isRecord(data) ? data : {}
    const jobId = asText(info.job_id || info.jobId)
    if (jobId && ctx && ctx.storage && typeof ctx.storage.set === 'function') {
      await ctx.storage.set('last_pull_job_id', jobId)
    }
    return {
      text:
        '已提交模型下载任务：' +
        modelId +
        '（来源：' +
        source +
        (jobId ? '，jobId：' + jobId : '') +
        '）。',
      data: info,
      ui: {
        kind: 'card',
        title: '模型下载已启动',
        body: modelId + ' | 来源 ' + source + ' | jobId ' + (jobId || 'pending')
      }
    }
  }

  async function localHubPullStatus(input, ctx) {
    const params = isRecord(input) ? input : {}
    let jobId = asText(params.jobId)
    if (!jobId && ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      jobId = asText(await ctx.storage.get('last_pull_job_id'))
    }
    const safeJobId = assertSafeSegment(jobId, 'jobId')
    const data = await hubFetch(ctx, 'GET', '/api/v1/models/pull/' + safeJobId)
    const info = isRecord(data) ? data : {}
    const state = asText(info.status || info.state) || 'unknown'
    const rawProgress = typeof info.progress === 'number' ? info.progress : null
    const progress =
      rawProgress === null
        ? null
        : Math.round((rawProgress <= 1 ? rawProgress * 100 : rawProgress) * 100) / 100
    return {
      text:
        '下载任务 ' +
        jobId +
        ' 状态：' +
        state +
        (progress !== null ? '（' + progress + '%）' : ''),
      data: info,
      ui: {
        kind: 'card',
        title: '模型下载进度',
        body: jobId + ' | ' + state + (progress !== null ? ' | ' + progress + '%' : '')
      }
    }
  }

  async function localHubDeleteModel(input, ctx) {
    const params = isRecord(input) ? input : {}
    if (params.confirm !== true) {
      throw new Error('删除本地模型属于不可逆操作，请先向用户确认后再传入 confirm: true。')
    }
    const modelId = asText(params.modelId)
    const safeModelId = assertSafeSegment(modelId, 'modelId')
    const data = await hubFetch(ctx, 'DELETE', '/api/v1/models/' + safeModelId)
    return {
      text: '已删除本地模型：' + modelId,
      data: isRecord(data) ? data : { deleted: true, modelId },
      ui: {
        kind: 'card',
        title: '模型已删除',
        body: '已释放模型 ' + modelId + ' 占用的磁盘空间。'
      }
    }
  }

  const root = (globalThis.olaExtension = globalThis.olaExtension || {})
  root.handlers = root.handlers || {}
  root.handlers.localHubHealth = localHubHealth
  root.handlers.localHubListModels = localHubListModels
  root.handlers.localHubPullModel = localHubPullModel
  root.handlers.localHubPullStatus = localHubPullStatus
  root.handlers.localHubDeleteModel = localHubDeleteModel
})()
