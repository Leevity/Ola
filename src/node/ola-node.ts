/**
 * WP-4.4: Headless Linux/Server `ola-node` Entrypoint (zero Electron imports).
 *
 * Usage:
 *   node dist/node/ola-node.js --node-id <id> --data-dir ~/.ola-node --workspace /srv/repo [--print-capabilities]
 */

import os from 'node:os'
import path from 'node:path'
import { HeadlessNodeCoordinator } from './node-coordinator'

export interface OlaNodeCliOptions {
  nodeId: string
  dataDir: string
  workspacePaths: string[]
  printCapabilities: boolean
}

export function parseOlaNodeArgs(argv: readonly string[]): OlaNodeCliOptions {
  let nodeId = `ola-node-${os.hostname()}`
  let dataDir = path.join(os.homedir(), '.ola-node')
  const workspacePaths: string[] = []
  let printCapabilities = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--node-id' && argv[i + 1]) {
      nodeId = argv[++i]
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i]
    } else if (arg === '--workspace' && argv[i + 1]) {
      workspacePaths.push(argv[++i])
    } else if (arg === '--print-capabilities') {
      printCapabilities = true
    }
  }

  return { nodeId, dataDir, workspacePaths, printCapabilities }
}

export function startOlaNode(argv: readonly string[] = process.argv.slice(2)): HeadlessNodeCoordinator {
  const opts = parseOlaNodeArgs(argv)
  const coordinator = new HeadlessNodeCoordinator({
    nodeId: opts.nodeId,
    dataDir: opts.dataDir,
    workspacePaths: opts.workspacePaths
  })

  if (opts.printCapabilities) {
    process.stdout.write(`${JSON.stringify(coordinator.capabilities, null, 2)}\n`)
  }
  return coordinator
}
