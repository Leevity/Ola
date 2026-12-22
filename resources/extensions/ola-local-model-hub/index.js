// Single-file V1 sandbox entry synced from handlers/model-hub.js, handlers/train-pipeline.js, handlers/serve-bridge.js.
// Do not use require(), import, Node, Electron, fs, child_process, or direct fetch here — use ctx.fetch only.

// --- handlers/model-hub.js ---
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

// --- handlers/train-pipeline.js ---
;(() => {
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

  function parseQuantTypes(inputQuants, configQuants) {
    if (Array.isArray(inputQuants) && inputQuants.length > 0) {
      return [...new Set(inputQuants.map(asText).filter(Boolean))]
    }
    const fallback = asText(configQuants) || 'Q8_0,Q4_K_M'
    return [...new Set(fallback.split(',').map(asText).filter(Boolean))]
  }

  async function localHubCreateProject(input, ctx) {
    const params = isRecord(input) ? input : {}
    const name = asText(params.name)
    const systemPrompt = typeof params.systemPrompt === 'string' ? params.systemPrompt : ''
    const datasetJsonl = typeof params.datasetJsonl === 'string' ? params.datasetJsonl : ''
    if (!name) throw new Error('缺少必填参数：name')
    if (!systemPrompt.trim()) throw new Error('缺少必填参数：systemPrompt')
    if (!Array.isArray(params.tools) || params.tools.length === 0) {
      throw new Error('tools 必须为非空数组（来自 .ola-brain/tools.json）。')
    }
    if (!datasetJsonl.trim()) throw new Error('缺少必填参数：datasetJsonl')

    const baseModel =
      asText(params.baseModel) ||
      asText(ctx && ctx.config ? ctx.config.defaultBaseModel : '') ||
      'Qwen/Qwen2.5-0.5B-Instruct'

    const body = {
      name,
      base: baseModel,
      system_txt: systemPrompt,
      tools_json: params.tools,
      dataset_jsonl: datasetJsonl
    }

    const data = await hubFetch(ctx, 'POST', '/api/v1/projects', body)
    const info = isRecord(data) ? data : {}
    const projectId = asText(info.project_id || info.projectId || info.id)
    if (projectId && ctx && ctx.storage && typeof ctx.storage.set === 'function') {
      await ctx.storage.set('last_project_id', projectId)
    }
    return {
      text:
        '已创建微调项目：' +
        name +
        (projectId ? '（projectId：' + projectId + '）' : '') +
        '，底座：' +
        baseModel,
      data: info,
      ui: {
        kind: 'card',
        title: '微调项目已创建',
        body: name + ' | 底座 ' + baseModel + ' | projectId ' + (projectId || 'pending')
      }
    }
  }

  async function localHubCheckDataset(input, ctx) {
    const params = isRecord(input) ? input : {}
    let projectId = asText(params.projectId)
    if (!projectId && ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      projectId = asText(await ctx.storage.get('last_project_id'))
    }
    const safeProjectId = assertSafeSegment(projectId, 'projectId')
    const data = await hubFetch(ctx, 'POST', '/api/v1/projects/' + safeProjectId + '/check', {})
    const info = isRecord(data) ? data : {}
    const verdict = asText(info.verdict).toLowerCase()
    const passed = verdict ? verdict !== 'block' : info.passed !== false && info.ok !== false
    const sampleCount = info.dataset_rows ?? info.sample_count
    return {
      text:
        '项目 ' +
        projectId +
        ' 数据体检' +
        (passed ? '通过' : '发现问题') +
        (verdict ? '（' + verdict.toUpperCase() + '）' : '') +
        '。',
      data: info,
      ui: {
        kind: 'card',
        title: passed ? '数据体检通过' : '数据体检未通过',
        body:
          'projectId ' +
          projectId +
          (verdict ? ' | ' + verdict.toUpperCase() : '') +
          (sampleCount !== undefined ? ' | 样本数 ' + sampleCount : '')
      }
    }
  }

  async function localHubStartTrain(input, ctx) {
    const params = isRecord(input) ? input : {}
    let projectId = asText(params.projectId)
    if (!projectId && ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      projectId = asText(await ctx.storage.get('last_project_id'))
    }
    const safeProjectId = assertSafeSegment(projectId, 'projectId')

    const hyperparams = {}
    if (typeof params.epochs === 'number' && Number.isFinite(params.epochs))
      hyperparams.epochs = params.epochs
    if (typeof params.learningRate === 'number' && Number.isFinite(params.learningRate)) {
      hyperparams.learning_rate = params.learningRate
    }
    if (typeof params.loraRank === 'number' && Number.isInteger(params.loraRank)) {
      hyperparams.lora_rank = params.loraRank
    }
    if (typeof params.maxSeqLen === 'number' && Number.isInteger(params.maxSeqLen)) {
      hyperparams.max_seq_len = params.maxSeqLen
    }
    const body = {
      auto_vram: params.autoTune !== false
    }
    if (asText(params.baseModel)) body.base = asText(params.baseModel)
    if (Object.keys(hyperparams).length > 0) body.hyperparams = hyperparams

    const data = await hubFetch(ctx, 'POST', '/api/v1/projects/' + safeProjectId + '/train', body)
    const info = isRecord(data) ? data : {}
    const runId = asText(info.run_id || info.runId || info.id)
    if (runId && ctx && ctx.storage && typeof ctx.storage.set === 'function') {
      await ctx.storage.set('last_run_id', runId)
    }
    return {
      text:
        '已启动 hf_peft LoRA 训练（projectId：' +
        projectId +
        (runId ? '，runId：' + runId : '') +
        '）。',
      data: info,
      ui: {
        kind: 'card',
        renderer: 'train_scoreboard',
        props: {
          title: '训练已启动',
          runId: runId || '-',
          status: asText(info.status) || 'running',
          progress: 0,
          metrics: [],
          logs: []
        }
      }
    }
  }

  async function localHubRunStatus(input, ctx) {
    const params = isRecord(input) ? input : {}
    let runId = asText(params.runId)
    if (!runId && ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      runId = asText(await ctx.storage.get('last_run_id'))
    }
    const safeRunId = assertSafeSegment(runId, 'runId')
    const tailLines =
      typeof params.tailLines === 'number' &&
      Number.isInteger(params.tailLines) &&
      params.tailLines > 0
        ? Math.min(params.tailLines, 500)
        : 40
    const data = await hubFetch(
      ctx,
      'GET',
      '/api/v1/runs/' + safeRunId + '?tail=' + encodeURIComponent(String(tailLines))
    )
    const info = isRecord(data) ? data : {}
    const status = asText(info.status || info.state) || 'unknown'
    const progressObj = isRecord(info.progress) ? info.progress : null
    const step = progressObj ? progressObj.step : info.step
    const totalSteps = progressObj ? progressObj.total_steps : (info.total_steps ?? info.totalSteps)
    const loss = progressObj && typeof progressObj.loss === 'number' ? progressObj.loss : info.loss
    const progressPct =
      typeof info.progress === 'number'
        ? info.progress
        : typeof step === 'number' && typeof totalSteps === 'number' && totalSteps > 0
          ? Math.round((step / totalSteps) * 100)
          : 0
    const logs = Array.isArray(info.log_tail)
      ? info.log_tail
      : Array.isArray(info.logs)
        ? info.logs
        : []
    const evalObj = isRecord(info.eval) ? info.eval : null
    const lossText = typeof loss === 'number' ? '，loss=' + loss.toFixed(4) : ''
    return {
      text: '任务 ' + runId + ' 状态：' + status + lossText,
      data: info,
      ui: {
        kind: 'card',
        renderer: 'train_scoreboard',
        props: {
          title: '训练看板',
          runId,
          status,
          progress: progressPct,
          step,
          totalSteps,
          loss,
          evalComparison: info.eval_comparison ?? info.evalComparison ?? (evalObj ? evalObj : null),
          releaseGate:
            info.release_gate ??
            info.releaseGate ??
            (evalObj ? (evalObj.release_gate ?? null) : null),
          artifacts: Array.isArray(info.artifacts)
            ? info.artifacts
            : Array.isArray(info.files)
              ? info.files
              : [],
          logs
        }
      }
    }
  }

  async function localHubEvalAndExport(input, ctx) {
    const params = isRecord(input) ? input : {}
    let runId = asText(params.runId)
    if (!runId && ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      runId = asText(await ctx.storage.get('last_run_id'))
    }
    const safeRunId = assertSafeSegment(runId, 'runId')
    const quantTypes = parseQuantTypes(
      params.quantTypes,
      ctx && ctx.config ? ctx.config.defaultQuantTypes : ''
    )

    const evalPayload = await hubFetch(ctx, 'POST', '/api/v1/runs/' + safeRunId + '/evaluate', {})
    const evalInfo = isRecord(evalPayload) ? evalPayload : {}
    const gate = isRecord(evalInfo.release_gate)
      ? evalInfo.release_gate
      : isRecord(evalInfo.releaseGate)
        ? evalInfo.releaseGate
        : null
    const gatePassed = gate ? gate.passed === true : evalInfo.passed === true

    if (!gatePassed) {
      return {
        text: '三段评测未通过 release_gate，已中止 GGUF 导出（runId：' + runId + '）。',
        data: {
          runId,
          evaluate: evalInfo,
          exported: false,
          releaseGatePassed: false
        },
        ui: {
          kind: 'card',
          renderer: 'train_scoreboard',
          props: {
            title: 'release_gate 未通过',
            runId,
            status: 'gate_failed',
            progress: 100,
            evalComparison:
              evalInfo.eval_comparison ?? evalInfo.evalComparison ?? evalInfo.stages ?? null,
            releaseGate: gate || { passed: false },
            artifacts: [],
            logs: []
          }
        }
      }
    }

    const exportPayload = await hubFetch(ctx, 'POST', '/api/v1/runs/' + safeRunId + '/export', {
      quant_types: quantTypes,
      register: params.registerToLibrary !== false
    })
    const exportInfo = isRecord(exportPayload) ? exportPayload : {}
    const artifacts = Array.isArray(exportInfo.files)
      ? exportInfo.files
      : Array.isArray(exportInfo.artifacts)
        ? exportInfo.artifacts
        : []

    return {
      text:
        '三段评测通过 release_gate，已导出 GGUF（' +
        quantTypes.join(', ') +
        '）' +
        (params.registerToLibrary !== false ? '并注册进本地模型库。' : '。'),
      data: {
        runId,
        evaluate: evalInfo,
        export: exportInfo,
        exported: true,
        releaseGatePassed: true,
        quantTypes
      },
      ui: {
        kind: 'card',
        renderer: 'train_scoreboard',
        props: {
          title: '评测通过并完成 GGUF 导出',
          runId,
          status: 'exported',
          progress: 100,
          evalComparison:
            evalInfo.eval_comparison ?? evalInfo.evalComparison ?? evalInfo.stages ?? null,
          releaseGate: gate || { passed: true },
          artifacts,
          logs: []
        }
      }
    }
  }

  const root = (globalThis.olaExtension = globalThis.olaExtension || {})
  root.handlers = root.handlers || {}
  root.handlers.localHubCreateProject = localHubCreateProject
  root.handlers.localHubCheckDataset = localHubCheckDataset
  root.handlers.localHubStartTrain = localHubStartTrain
  root.handlers.localHubRunStatus = localHubRunStatus
  root.handlers.localHubEvalAndExport = localHubEvalAndExport
})()

// --- handlers/serve-bridge.js ---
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
