import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskTicketStore } from '../../src/main/domain/task-ticket-store'
import { WorkspaceBindingStore } from '../../src/main/domain/workspace-binding-store'
import { MEMORY_LAYER_TOKEN_QUOTAS } from '../../src/shared/memory/memory-scope'
import { ScopedMemoryRetriever } from '../../src/main/memory/scoped-memory-retriever'
import { evaluateMemoryPromotion } from '../../src/main/memory/memory-promotion'
import { allocateContextBudget, auditContextBudget } from '../../src/shared/agent/context-budget'
import { processHeavyToolOutput } from '../../src/main/runtime/heavy-output-subrun'
import { validateDagPlan, selectRunnableSteps } from '../../src/main/orchestrator/dag-planner'
import { HandoffStore } from '../../src/main/orchestrator/handoff-store'
import { EdgeOrchestrator } from '../../src/main/orchestrator/orchestrator'
import { buildSanitizedCapabilityTags } from '../../src/main/remote/mesh-capability-tags'
import {
  redactRunnerText,
  resolveEffectivePermissionMode
} from '../../src/main/external-runners/external-cli-runner'
import { AcpRunnerAdapter } from '../../src/main/external-runners/acp-runner-adapter'
import { CursorCliRunner } from '../../src/main/external-runners/cursor-cli-runner'
import { ArtifactCollector } from '../../src/main/external-runners/artifact-collector'
import { HeadlessNodeCoordinator } from '../../src/node/node-coordinator'
import {
  OLA_REMOTE_RPC_VERSION,
  parseRemoteAgentRpc
} from '../../src/shared/remote-agent-protocol'

describe('Phase 4 Unification (WP-4.1 / WP-4.2 / WP-4.3 / WP-4.4)', () => {
  it('WP-4.1: TaskTicketStore and WorkspaceBindingStore isolate workspaces and hash paths', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-p4-domain-'))
    const ticketStore = new TaskTicketStore(path.join(tmpDir, 'tickets.json'))
    const bindingStore = new WorkspaceBindingStore(path.join(tmpDir, 'bindings.json'))

    const binding = bindingStore.bind({
      workspaceId: 'ws-alpha',
      localPath: '/Users/dev/secret-project'
    })
    expect(binding.workspaceHash).toMatch(/^[a-f0-9]{32}$/)
    expect(binding.workspaceHash).not.toContain('secret-project')

    const ticket = ticketStore.create({
      title: 'Implement OAuth',
      workspaceId: 'ws-alpha',
      assistantId: 'assistant:coder'
    })
    ticketStore.attachSession(ticket.ticketId, 'sess-1')
    expect(ticketStore.get(ticket.ticketId)?.sessionIds).toEqual(['sess-1'])

    const parsedRpc = parseRemoteAgentRpc({
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.task.submit',
      requestId: 'req-1',
      grantId: 'grant-1',
      workspaceId: 'ws-alpha',
      profileId: 'default',
      prompt: 'Run tests',
      assistantId: 'assistant:coder',
      ticketId: ticket.ticketId
    })
    expect(parsedRpc.ok).toBe(true)
  })

  it('WP-4.2: 4-layer memory quotas, promotion secret-blocking, context budget, and heavy output offload', async () => {
    expect(MEMORY_LAYER_TOKEN_QUOTAS).toEqual({
      L1_account: 800,
      L2_assistant: 600,
      L3_workspace: 1500,
      L4_task: 2000
    })

    const retriever = new ScopedMemoryRetriever([
      { id: 'm1', layer: 'L1_account', accountId: 'acc-1', content: 'Prefers concise Chinese', confidence: 0.9, updatedAt: 10 },
      { id: 'm2', layer: 'L3_workspace', workspaceId: 'ws-1', content: 'Uses Vitest', confidence: 0.9, updatedAt: 20 },
      { id: 'm3', layer: 'L3_workspace', workspaceId: 'ws-other', content: 'Should not leak', confidence: 1.0, updatedAt: 30 }
    ])
    const res = retriever.retrieve({
      filter: { accountId: 'acc-1', workspaceId: 'ws-1' }
    })
    expect(res.items.map((i) => i.id)).toEqual(['m1', 'm2'])

    const blockedSecret = evaluateMemoryPromotion({
      item: {
        id: 'm-sec',
        layer: 'L4_task',
        content: 'API key is sk-1234567890abcdefghijklmnop',
        confidence: 0.95,
        updatedAt: 1
      },
      targetLayer: 'L3_workspace',
      reason: 'test'
    })
    expect(blockedSecret.approved).toBe(false)

    const budget = allocateContextBudget(100_000)
    expect(budget.systemAndToolsMaxTokens).toBe(20_000)
    expect(budget.memoryMaxTokens).toBe(15_000)
    expect(budget.handoffAndSummaryMaxTokens).toBe(15_000)
    expect(budget.recentConversationMaxTokens).toBe(35_000)
    expect(budget.outputReserveMinTokens).toBe(15_000)

    const audit = auditContextBudget(budget, {
      systemAndToolsTokens: 10_000,
      memoryTokens: 5_000,
      handoffAndSummaryTokens: 5_000,
      recentConversationTokens: 20_000,
      reservedOutputTokens: 20_000
    })
    expect(audit.withinBudget).toBe(true)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-heavy-'))
    const huge = 'line of log output\n'.repeat(2_000) // > 8,000 tokens
    const offloaded = await processHeavyToolOutput({
      toolName: 'run_shell',
      rawOutput: huge,
      storageDir: tmpDir
    })
    expect(offloaded.offloaded).toBe(true)
    expect(offloaded.artifactPath && fs.existsSync(offloaded.artifactPath)).toBe(true)
  })

  it('WP-4.3: edge DAG planner max-3 concurrency, approval gate, and crash takeover marks side-effects needs_review', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-p4-orch-'))
    const ticketStore = new TaskTicketStore(path.join(tmpDir, 'tickets.json'))
    const handoffStore = new HandoffStore(path.join(tmpDir, 'handoffs.json'))
    const orchestrator = new EdgeOrchestrator({
      nodeId: 'mac-node-1',
      ticketStore,
      handoffStore
    })

    const ticket = ticketStore.create({ title: 'Release v2', workspaceId: 'ws-1' })
    const plan = {
      ticketId: ticket.ticketId,
      workspaceId: 'ws-1',
      createdAt: Date.now(),
      steps: [
        { stepId: 's1', title: 'Lint', goal: 'Run lint', dependsOn: [] },
        { stepId: 's2', title: 'Test', goal: 'Run tests', dependsOn: [] },
        { stepId: 's3', title: 'Typecheck', goal: 'Run tsc', dependsOn: [] },
        { stepId: 's4', title: 'Extra', goal: 'Run extra', dependsOn: [] },
        { stepId: 's5', title: 'Deploy', goal: 'Deploy prod', dependsOn: ['s1'], hasSideEffects: true }
      ]
    }
    expect(validateDagPlan(plan).valid).toBe(true)
    expect(selectRunnableSteps(plan, {}).length).toBe(3) // max concurrent children = 3

    const lease = orchestrator.registerPlan(plan)
    expect(lease.term).toBe(1)

    // Simulate in-flight side-effect step before coordinator crash/takeover
    lease.stepCheckpoints.s5.state = 'running'
    const recovered = orchestrator.recoverCoordinator(ticket.ticketId, 'linux-node-2')
    expect(recovered.term).toBe(2)
    expect(recovered.stepCheckpoints.s5.state).toBe('needs_review')

    const tags = buildSanitizedCapabilityTags({
      nodeRole: 'desktop',
      runners: ['claude-code', 'cursor'],
      workspaceKeys: ['/Users/secret/path/my-private-repo']
    })
    expect(JSON.stringify(tags)).not.toContain('my-private-repo')
  })

  it('WP-4.4: external runners enforce standard mode by default, redact secrets, and ola-node runs headless', async () => {
    expect(resolveEffectivePermissionMode(undefined)).toBe('standard')
    expect(resolveEffectivePermissionMode('full-access', false)).toBe('standard')
    expect(resolveEffectivePermissionMode('full-access', true)).toBe('full-access')

    const cursor = new CursorCliRunner()
    expect(cursor.buildArgs({ runnerId: 'cursor', cwd: '/tmp', prompt: 'fix bug' })).not.toContain('--force')
    expect(
      cursor.buildArgs({
        runnerId: 'cursor',
        cwd: '/tmp',
        prompt: 'fix bug',
        permissionMode: 'full-access',
        allowFullAccess: true
      })
    ).toContain('--force')

    const acp = new AcpRunnerAdapter(
      {
        id: 'claude-code',
        name: 'Claude Code',
        protocol: 'acp',
        executable: 'claude',
        available: true,
        defaultPermissionMode: 'standard',
        supportedPermissionModes: ['standard', 'full-access']
      },
      async ({ onChunk }) => {
        onChunk('Using token sk-1234567890abcdefghijklmnop')
        return { exitCode: 0 }
      }
    )
    const runRes = await acp.run({ runnerId: 'claude-code', cwd: '/tmp', prompt: 'check' })
    expect(runRes.ok).toBe(true)
    expect(runRes.output).not.toContain('sk-1234567890')
    expect(redactRunnerText('Bearer abcdefghijklmnopqrstuvwxyz123')).toContain('[REDACTED_SECRET]')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-node-'))
    const artifacts = new ArtifactCollector(path.join(tmpDir, 'artifacts'))
    const savedArt = artifacts.collectTextArtifact({
      workspaceId: 'ws-1',
      kind: 'diff',
      label: 'git-diff',
      content: 'diff --git a/a.ts b/a.ts\n+sk-1234567890abcdefghijklmnop'
    })
    expect(artifacts.get(savedArt.artifactId)?.content).not.toContain('sk-1234567890')

    const node = new HeadlessNodeCoordinator({
      nodeId: 'linux-srv-1',
      dataDir: path.join(tmpDir, 'node-data'),
      workspacePaths: [tmpDir],
      runners: ['codex']
    })
    expect(node.capabilities.nodeRole).toBe('ola-node')
    expect(node.capabilities.canCoordinate).toBe(true)
    expect(node.capabilities.runners).toEqual(['codex'])
  })
})
