import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SFTPWrapper, Stats } from 'ssh2'

export interface ReadTextFileLinesResult {
  content: string
  name: string
  path: string
  lineCount: number
  maxLines: number
  truncated: boolean
}

export type SftpTransferScanEntry = {
  path: string
  kind: 'file' | 'directory'
  size: number
}

/** Read a remote file into a Buffer via SFTP. */
export function sftpReadFile(sftp: SFTPWrapper, filePath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    sftp.readFile(filePath, (error, value) => (error ? reject(error) : resolve(value)))
  })
}

/** Write a string or Buffer to a remote file via SFTP. */
export function sftpWriteFile(
  sftp: SFTPWrapper,
  filePath: string,
  content: string | Buffer
): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.writeFile(filePath, content, (error) => (error ? reject(error) : resolve()))
  })
}

function sftpAppendFile(sftp: SFTPWrapper, filePath: string, content: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.open(filePath, 'a', (openError, handle) => {
      if (openError || !handle) return reject(openError ?? new Error('Remote file open failed'))
      sftp.write(handle, content, 0, content.length, 0, (writeError) => {
        sftp.close(handle, (closeError) => {
          if (writeError) return reject(writeError)
          if (closeError) return reject(closeError)
          resolve()
        })
      })
    })
  })
}

/** Read a remote file tail starting at byte offset via SFTP. */
export function sftpReadRange(
  sftp: SFTPWrapper,
  filePath: string,
  offset: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    sftp.open(filePath, 'r', (openError, handle) => {
      if (openError || !handle) return reject(openError ?? new Error('Remote file open failed'))
      sftp.stat(filePath, (statError, stats) => {
        if (statError) {
          sftp.close(handle, () => reject(statError))
          return
        }
        const length = Math.max(0, stats.size - offset)
        const output = Buffer.alloc(length)
        if (length === 0) {
          sftp.close(handle, (closeError) => (closeError ? reject(closeError) : resolve(output)))
          return
        }
        sftp.read(handle, output, 0, length, offset, (readError, bytesRead) => {
          sftp.close(handle, (closeError) => {
            if (readError) return reject(readError)
            if (closeError) return reject(closeError)
            resolve(output.subarray(0, bytesRead))
          })
        })
      })
    })
  })
}

/** Ensure a remote directory exists via SFTP. */
export function sftpMakeDirectory(sftp: SFTPWrapper, directoryPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.stat(directoryPath, (statError, stats) => {
      if (!statError)
        return stats.isDirectory() ? resolve() : reject(new Error('Remote path is not a directory'))
      sftp.mkdir(directoryPath, (error) => (error ? reject(error) : resolve()))
    })
  })
}

/** Remove a remote file via SFTP. */
export function sftpDeleteFile(sftp: SFTPWrapper, filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.unlink(filePath, (error) => (error ? reject(error) : resolve()))
  })
}

/** Rename or move a remote file via SFTP. */
export function sftpMoveFile(sftp: SFTPWrapper, fromPath: string, toPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.rename(fromPath, toPath, (error) => (error ? reject(error) : resolve()))
  })
}

/** Resolve a canonical path via SFTP. */
export function sftpRealPath(sftp: SFTPWrapper, inputPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    sftp.realpath(inputPath, (error, value) => (error ? reject(error) : resolve(value)))
  })
}

/** Slice and format text content to at most `maxLines` lines. */
export function formatSshTextFileLines(
  content: string,
  filePath: string,
  maxLines: number
): ReadTextFileLinesResult {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  return {
    content: lines.slice(0, maxLines).join('\n'),
    name: path.basename(filePath),
    path: filePath,
    lineCount: lines.length,
    maxLines,
    truncated: lines.length > maxLines
  }
}

/** Stat a remote path via SFTP. */
export function sftpStat(sftp: SFTPWrapper, remotePath: string): Promise<Stats> {
  return new Promise((resolve, reject) => {
    sftp.stat(remotePath, (error, value) => (error ? reject(error) : resolve(value)))
  })
}

/** Upload a local file or directory tree to a remote directory via SFTP. */
export async function uploadSftpPath(
  sftp: SFTPWrapper,
  localPath: string,
  remoteDir: string,
  resume = false
): Promise<number> {
  let bytes = 0
  const upload = async (source: string, destination: string): Promise<void> => {
    const stats = await fs.promises.stat(source)
    if (stats.isDirectory()) {
      await sftpMakeDirectory(sftp, destination)
      for (const entry of await fs.promises.readdir(source)) {
        await upload(path.join(source, entry), path.posix.join(destination, entry))
      }
      return
    }
    const content = await fs.promises.readFile(source)
    let offset = 0
    if (resume) {
      try {
        const existing = await sftpStat(sftp, destination)
        if (existing.size > 0 && existing.size < content.byteLength) offset = existing.size
      } catch {
        // A missing destination starts from zero.
      }
    }
    if (offset > 0) await sftpAppendFile(sftp, destination, content.subarray(offset))
    else await sftpWriteFile(sftp, destination, content)
    bytes += content.byteLength - offset
  }
  await upload(localPath, path.posix.join(remoteDir, path.basename(localPath)))
  return bytes
}

/** Download a remote file or directory tree to a local directory via SFTP. */
export async function downloadSftpPath(
  sftp: SFTPWrapper,
  remotePath: string,
  localDir: string,
  resume = false
): Promise<number> {
  let bytes = 0
  const download = async (source: string, destination: string): Promise<void> => {
    const stats = await sftpStat(sftp, source)
    if (stats.isDirectory()) {
      await fs.promises.mkdir(destination, { recursive: true })
      const entries = await new Promise<Parameters<Parameters<SFTPWrapper['readdir']>[1]>[1]>(
        (resolve, reject) => {
          sftp.readdir(source, (error, list) => (error ? reject(error) : resolve(list)))
        }
      )
      for (const entry of entries)
        await download(
          path.posix.join(source, entry.filename),
          path.join(destination, entry.filename)
        )
      return
    }
    await fs.promises.mkdir(path.dirname(destination), { recursive: true })
    let offset = 0
    if (resume) {
      try {
        const existing = await fs.promises.stat(destination)
        if (existing.size > 0 && existing.size < stats.size) offset = existing.size
      } catch {
        // A missing destination starts from zero.
      }
    }
    const content =
      offset > 0 ? await sftpReadRange(sftp, source, offset) : await sftpReadFile(sftp, source)
    if (offset > 0) await fs.promises.appendFile(destination, content)
    else await fs.promises.writeFile(destination, content)
    bytes += content.byteLength - offset
  }
  await download(remotePath, path.join(localDir, path.posix.basename(remotePath)))
  return bytes
}

/** Copy a file or directory tree directly between two SFTP sessions. */
export async function copySftpPath(
  sourceSftp: SFTPWrapper,
  targetSftp: SFTPWrapper,
  sourcePath: string,
  targetDir: string,
  resume = false
): Promise<number> {
  let bytes = 0
  const copy = async (source: string, destination: string): Promise<void> => {
    const stats = await sftpStat(sourceSftp, source)
    if (stats.isDirectory()) {
      await sftpMakeDirectory(targetSftp, destination)
      const entries = await new Promise<Parameters<Parameters<SFTPWrapper['readdir']>[1]>[1]>(
        (resolve, reject) => {
          sourceSftp.readdir(source, (error, list) => (error ? reject(error) : resolve(list)))
        }
      )
      for (const entry of entries)
        await copy(
          path.posix.join(source, entry.filename),
          path.posix.join(destination, entry.filename)
        )
      return
    }
    const content = await sftpReadFile(sourceSftp, source)
    let offset = 0
    if (resume) {
      try {
        const existing = await sftpStat(targetSftp, destination)
        if (existing.size > 0 && existing.size < content.byteLength) offset = existing.size
      } catch {
        // A missing destination starts from zero.
      }
    }
    if (offset > 0) await sftpAppendFile(targetSftp, destination, content.subarray(offset))
    else await sftpWriteFile(targetSftp, destination, content)
    bytes += content.byteLength - offset
  }
  await copy(sourcePath, path.posix.join(targetDir, path.posix.basename(sourcePath)))
  return bytes
}

/** Enumerate a transfer source before execution so callers can preview scope and bytes. */
export async function scanSftpPath(
  sftp: SFTPWrapper,
  remotePath: string
): Promise<{ entries: SftpTransferScanEntry[]; bytes: number }> {
  const entries: SftpTransferScanEntry[] = []
  let bytes = 0
  const scan = async (source: string): Promise<void> => {
    const stats = await sftpStat(sftp, source)
    const directory = stats.isDirectory()
    entries.push({ path: source, kind: directory ? 'directory' : 'file', size: stats.size })
    if (!directory) {
      bytes += stats.size
      return
    }
    const children = await new Promise<Parameters<Parameters<SFTPWrapper['readdir']>[1]>[1]>(
      (resolve, reject) => {
        sftp.readdir(source, (error, list) => (error ? reject(error) : resolve(list)))
      }
    )
    for (const child of children) await scan(path.posix.join(source, child.filename))
  }
  await scan(remotePath)
  return { entries, bytes }
}

/** Read immediate entries of a remote directory via SFTP. */
export function sftpReadDirectory(sftp: SFTPWrapper, filePath: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    sftp.readdir(filePath, (error, entries) => {
      if (error) return reject(error)
      resolve(
        entries.map((entry) => ({
          name: entry.filename,
          path: entry.filename,
          type: entry.attrs.isDirectory() ? 'directory' : 'file',
          size: entry.attrs.size,
          mtimeMs: entry.attrs.mtime * 1000
        }))
      )
    })
  })
}

/** Walk a remote directory tree and match entries against a glob pattern. */
export function sftpGlob(
  sftp: SFTPWrapper,
  rootPath: string,
  pattern: string,
  skipSymlinks = false
): Promise<Array<{ path: string; type: 'file' | 'directory' }>> {
  const normalizedPattern = pattern.replaceAll('\\', '/').replace(/^\.\//, '')
  let expressionSource = ''
  for (let index = 0; index < normalizedPattern.length; index += 1) {
    const remaining = normalizedPattern.slice(index)
    if (remaining.startsWith('**/')) {
      expressionSource += '(?:.*/)?'
      index += 2
    } else if (remaining.startsWith('**')) {
      expressionSource += '.*'
      index += 1
    } else if (remaining[0] === '*') expressionSource += '[^/]*'
    else if (remaining[0] === '?') expressionSource += '[^/]'
    else expressionSource += remaining[0].replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  const expression = new RegExp(`^${expressionSource}$`)
  const results: Array<{ path: string; type: 'file' | 'directory' }> = []
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (results.length >= 1000 || depth > 32) return
    const entries = await new Promise<Parameters<Parameters<SFTPWrapper['readdir']>[1]>[1]>(
      (resolve, reject) => {
        sftp.readdir(directory, (error, list) => (error ? reject(error) : resolve(list)))
      }
    )
    for (const entry of entries) {
      if (results.length >= 1000) break
      if (skipSymlinks && entry.attrs.isSymbolicLink()) continue
      const absolute = `${directory.replace(/\/$/, '')}/${entry.filename}`
      const relative = absolute.replace(`${rootPath.replace(/\/$/, '')}/`, '')
      const type = entry.attrs.isDirectory() ? 'directory' : 'file'
      if (expression.test(relative) || expression.test(entry.filename))
        results.push({ path: absolute, type })
      if (type === 'directory') await visit(absolute, depth + 1)
    }
  }
  return visit(rootPath, 0).then(() => results)
}
