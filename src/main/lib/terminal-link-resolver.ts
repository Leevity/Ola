import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export interface ResolvedTerminalLink {
  path: string
  line?: number
  column?: number
}

export async function resolveTerminalLink(
  cwd: string,
  link: string
): Promise<ResolvedTerminalLink> {
  if (typeof link !== 'string' || link.length === 0 || link.length > 2_000) {
    throw new Error('Invalid terminal path')
  }
  const withColumn = link.match(/^(.*):(\d+):(\d+)$/)
  const withLine = withColumn ? null : link.match(/^(.*):(\d+)$/)
  const reference = withColumn?.[1] ?? withLine?.[1] ?? link
  const line = withColumn ? Number(withColumn[2]) : withLine ? Number(withLine[2]) : undefined
  const column = withColumn ? Number(withColumn[3]) : undefined
  if (!reference || /^https?:\/\//i.test(reference)) throw new Error('Invalid terminal path')
  const root = await realpath(cwd)
  const target = await realpath(isAbsolute(reference) ? reference : resolve(root, reference))
  const rootRelative = relative(root, target)
  if (rootRelative === '..' || rootRelative.startsWith(`..${sep}`) || isAbsolute(rootRelative)) {
    throw new Error('Path is outside the terminal workspace')
  }
  const info = await stat(target)
  if (!info.isFile() && !info.isDirectory()) throw new Error('Path is not a file or directory')
  return { path: target, ...(line ? { line } : {}), ...(column ? { column } : {}) }
}
