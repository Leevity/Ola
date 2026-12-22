// handlers/resume.js — multi-version resume upload/delete/default switch & structured profile
;(() => {
  const ns = (globalThis.olaJobApply = globalThis.olaJobApply || {})
  const { isRecord, readJsonFile, writeJsonFile, makeResult } = ns.store

  const INDEX_PATH = 'resumes/index.json'

  function defaultProfile() {
    return {
      name: '',
      phone: '',
      email: '',
      city: '',
      yearsOfExperience: 0,
      education: [],
      workExperience: [],
      projects: [],
      skills: [],
      targetRoles: [],
      expectedSalary: '',
      selfIntro: '',
      formFieldDefaults: {}
    }
  }

  async function loadResumeIndex(ctx) {
    const index = await readJsonFile(ctx, INDEX_PATH, null)
    if (isRecord(index) && Array.isArray(index.items)) {
      return index
    }
    return { defaultResumeId: null, items: [] }
  }

  async function saveResumeIndex(ctx, index) {
    return await writeJsonFile(ctx, INDEX_PATH, index)
  }

  function sanitizeFileName(rawName) {
    const base = String(rawName || 'resume.pdf')
      .replace(/[/\\]/g, '_')
      .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_')
      .trim()
    return base || 'resume.pdf'
  }

  function generateResumeId(label) {
    const slug = String(label || 'resume')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24)
    const suffix = Date.now().toString(36)
    return `res_${slug || 'v'}_${suffix}`
  }

  async function getResumeByIdOrDefault(ctx, resumeId) {
    const index = await loadResumeIndex(ctx)
    const targetId = resumeId || index.defaultResumeId
    if (!targetId) return { item: null, profile: null }
    const item = index.items.find((r) => r.id === targetId) || null
    if (!item) return { item: null, profile: null }
    const profile = await readJsonFile(ctx, item.profileRelPath, defaultProfile())
    return { item, profile }
  }

  async function jobResumeManage(input, ctx) {
    const params = isRecord(input) ? input : {}
    const action = String(params.action || '')
    const index = await loadResumeIndex(ctx)

    if (action === 'list') {
      return makeResult(`当前共有 ${index.items.length} 份简历。`, {
        defaultResumeId: index.defaultResumeId,
        items: index.items
      })
    }

    if (action === 'upload') {
      const label = String(params.label || '').trim() || '未命名简历'
      const fileName = sanitizeFileName(params.fileName || 'resume.pdf')
      const base64Content = typeof params.base64Content === 'string' ? params.base64Content : ''
      if (!base64Content) {
        throw new Error('upload action requires base64Content')
      }
      const id =
        typeof params.resumeId === 'string' && params.resumeId.trim()
          ? params.resumeId.trim().replace(/[^a-zA-Z0-9_-]/g, '_')
          : generateResumeId(label)
      const relPath = `resumes/${id}/${fileName}`
      const profileRelPath = `resumes/${id}/profile.json`
      const written = await ctx.files.writeBase64(relPath, base64Content)
      const now = Date.now()
      const item = {
        id,
        label,
        fileName,
        relPath: written.path,
        mimeType: typeof params.mimeType === 'string' ? params.mimeType : 'application/pdf',
        sizeBytes: written.size,
        sha256: written.sha256,
        tags: Array.isArray(params.tags)
          ? params.tags.map((t) => String(t).trim()).filter(Boolean)
          : [],
        profileRelPath,
        createdAt: now,
        updatedAt: now
      }

      const existingIdx = index.items.findIndex((r) => r.id === id)
      if (existingIdx >= 0) {
        item.createdAt = index.items[existingIdx].createdAt
        index.items[existingIdx] = item
      } else {
        index.items.push(item)
      }

      const profile = isRecord(params.profile)
        ? { ...defaultProfile(), ...params.profile }
        : await readJsonFile(ctx, profileRelPath, defaultProfile())
      await writeJsonFile(ctx, profileRelPath, profile)

      if (params.setAsDefault === true || !index.defaultResumeId) {
        index.defaultResumeId = id
      }
      await saveResumeIndex(ctx, index)

      return makeResult(`已上传简历「${label}」(${written.size} bytes)。`, {
        resume: item,
        defaultResumeId: index.defaultResumeId,
        profile
      })
    }

    if (action === 'set_default') {
      const targetId = String(params.resumeId || '').trim()
      const found = index.items.find((r) => r.id === targetId)
      if (!found) throw new Error(`Resume not found: ${targetId}`)
      index.defaultResumeId = targetId
      await saveResumeIndex(ctx, index)
      return makeResult(`已将「${found.label}」设为默认简历。`, {
        defaultResumeId: index.defaultResumeId,
        resume: found
      })
    }

    if (action === 'delete') {
      const targetId = String(params.resumeId || '').trim()
      const idx = index.items.findIndex((r) => r.id === targetId)
      if (idx < 0) throw new Error(`Resume not found: ${targetId}`)
      const [removed] = index.items.splice(idx, 1)
      await ctx.files.remove(removed.relPath)
      await ctx.files.remove(removed.profileRelPath)
      if (index.defaultResumeId === targetId) {
        index.defaultResumeId = index.items.length ? index.items[0].id : null
      }
      await saveResumeIndex(ctx, index)
      return makeResult(`已删除简历「${removed.label}」。`, {
        removedId: targetId,
        defaultResumeId: index.defaultResumeId,
        items: index.items
      })
    }

    if (action === 'save_profile') {
      const targetId = String(params.resumeId || index.defaultResumeId || '').trim()
      const found = index.items.find((r) => r.id === targetId)
      if (!found) throw new Error(`Resume not found: ${targetId}`)
      if (!isRecord(params.profile)) throw new Error('save_profile requires profile object')
      const current = await readJsonFile(ctx, found.profileRelPath, defaultProfile())
      const nextProfile = { ...current, ...params.profile }
      await writeJsonFile(ctx, found.profileRelPath, nextProfile)
      found.updatedAt = Date.now()
      await saveResumeIndex(ctx, index)
      return makeResult(`已保存简历「${found.label}」的结构化画像。`, {
        resumeId: found.id,
        profile: nextProfile
      })
    }

    if (action === 'get_profile') {
      const targetId = String(params.resumeId || index.defaultResumeId || '').trim()
      const found = index.items.find((r) => r.id === targetId)
      if (!found) {
        return makeResult('尚未上传任何简历。', { resume: null, profile: null })
      }
      const profile = await readJsonFile(ctx, found.profileRelPath, defaultProfile())
      return makeResult(`已读取简历「${found.label}」的结构化画像。`, {
        resume: found,
        profile
      })
    }

    throw new Error(`Unsupported job_resume_manage action: ${action}`)
  }

  ns.resume = {
    loadResumeIndex,
    getResumeByIdOrDefault,
    defaultProfile
  }

  globalThis.olaExtension.handlers.jobResumeManage = jobResumeManage
})()
