import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createTestDataDirectory } from '../_helpers/testDataDirectory.js'

test('预览不写入，迁移保留备份和已有字段，重复执行不再改动文件', async () => {
  const data = await createTestDataDirectory('zy-sidecar-migration')
  try {
    const projectDir = join(data.root, 'projects', 'fixture')
    mkdirSync(projectDir, { recursive: true })
    const sessionId = '00000000-0000-4000-8000-000000000001'
    const transcript = join(projectDir, `${sessionId}.jsonl`)
    const sidecar = join(projectDir, `${sessionId}.meta.json`)
    const invalidTranscript = join(projectDir, '00000000-0000-4000-8000-000000000002.jsonl')
    const truncatedTranscript = join(projectDir, '00000000-0000-4000-8000-000000000003.jsonl')
    const oldContent =
      '{"type":"user","message":{"content":"hello"}}\n' +
      '{"type":"custom-title","customTitle":"first"}\n' +
      '{"type":"custom-title","customTitle":"last"}\n'
    const invalidContent = `${oldContent}{broken}\n`
    const truncatedContent = `${oldContent}{`
    const oldSidecar = JSON.stringify({ version: 1, sessionId, tag: 'existing' })
    writeFileSync(transcript, oldContent)
    writeFileSync(sidecar, oldSidecar)
    writeFileSync(invalidTranscript, invalidContent)
    writeFileSync(truncatedTranscript, truncatedContent)

    const run = (...args: string[]) => {
      const result = spawnSync(
        process.execPath,
        [resolve(import.meta.dirname, '../../scripts/migrate-session-sidecars.ts'), ...args],
        { env: { ...process.env, ZY_CONFIG_DIR: data.root }, encoding: 'utf8' },
      )
      expect(result.status, result.stderr).toBe(0)
    }

    run()
    expect(readFileSync(transcript, 'utf8')).toBe(oldContent)
    expect(readFileSync(sidecar, 'utf8')).toBe(oldSidecar)
    expect(readdirSync(data.root)).toEqual(['projects'])

    run('--apply')
    const newTranscript = readFileSync(transcript, 'utf8')
    const newSidecar = readFileSync(sidecar, 'utf8')
    expect(JSON.parse(newTranscript)).toEqual({
      type: 'user',
      message: { content: [{ type: 'text', text: 'hello' }] },
    })
    expect(JSON.parse(newSidecar)).toEqual({
      version: 1,
      sessionId,
      tag: 'existing',
      customTitle: 'last',
    })
    expect(readFileSync(invalidTranscript, 'utf8')).toBe(invalidContent)
    expect(existsSync(invalidTranscript.replace(/\.jsonl$/, '.meta.json'))).toBe(false)
    expect(readFileSync(truncatedTranscript, 'utf8')).toBe(truncatedContent)
    expect(existsSync(truncatedTranscript.replace(/\.jsonl$/, '.meta.json'))).toBe(false)
    const backupDirs = readdirSync(data.root).filter((name) => name.startsWith('session-backups-'))
    expect(backupDirs).toHaveLength(1)
    expect(
      readFileSync(join(data.root, backupDirs[0]!, 'fixture', `${sessionId}.jsonl`), 'utf8'),
    ).toBe(oldContent)

    run('--apply')
    expect(readFileSync(transcript, 'utf8')).toBe(newTranscript)
    expect(readFileSync(sidecar, 'utf8')).toBe(newSidecar)
    expect(readdirSync(data.root).filter((name) => name.startsWith('session-backups-'))).toEqual(
      backupDirs,
    )
  } finally {
    await data.cleanup()
  }
}, 60000)
