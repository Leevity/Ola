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
