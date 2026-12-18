import { describe, expect, it } from 'vitest'
import { matchVoiceFastCommand } from '../../src/main/voice/voice-command-router'

describe('voice-command-router', () => {
  it('matches Chinese and English stop commands in desktop-steer mode', () => {
    expect(matchVoiceFastCommand('停止', 'desktop-steer')).toBe('stop')
    expect(matchVoiceFastCommand('停下！', 'desktop-steer')).toBe('stop')
    expect(matchVoiceFastCommand('别动了。', 'desktop-steer')).toBe('stop')
    expect(matchVoiceFastCommand('取消任务', 'desktop-steer')).toBe('stop')
    expect(matchVoiceFastCommand('STOP!', 'desktop-steer')).toBe('stop')
    expect(matchVoiceFastCommand('abort.', 'desktop-steer')).toBe('stop')
    expect(matchVoiceFastCommand('cancel', 'desktop-steer')).toBe('stop')
    expect(matchVoiceFastCommand('halt', 'desktop-steer')).toBe('stop')
  })

  it('matches Chinese and English pause, resume, and focus-main commands', () => {
    expect(matchVoiceFastCommand('暂停', 'desktop-steer')).toBe('pause')
    expect(matchVoiceFastCommand('等一下！', 'desktop-steer')).toBe('pause')
    expect(matchVoiceFastCommand('Hold on.', 'desktop-steer')).toBe('pause')

    expect(matchVoiceFastCommand('继续', 'desktop-steer')).toBe('resume')
    expect(matchVoiceFastCommand('继续执行。', 'desktop-steer')).toBe('resume')
    expect(matchVoiceFastCommand('Go ahead!', 'desktop-steer')).toBe('resume')

    expect(matchVoiceFastCommand('回到 Ola', 'desktop-steer')).toBe('focus-main')
    expect(matchVoiceFastCommand('打开ola', 'desktop-steer')).toBe('focus-main')
    expect(matchVoiceFastCommand('回到主界面', 'desktop-steer')).toBe('focus-main')
    expect(matchVoiceFastCommand('Back to Ola!', 'desktop-steer')).toBe('focus-main')
  })

  it('never matches fast commands when target is chat', () => {
    expect(matchVoiceFastCommand('停止', 'chat')).toBeNull()
    expect(matchVoiceFastCommand('stop', 'chat')).toBeNull()
    expect(matchVoiceFastCommand('暂停', 'chat')).toBeNull()
    expect(matchVoiceFastCommand('回到ola', 'chat')).toBeNull()
  })

  it('returns null for long sentences containing fast-command keywords (Semantic Steer)', () => {
    expect(matchVoiceFastCommand('等一下，帮我把停止按钮点掉', 'desktop-steer')).toBeNull()
    expect(matchVoiceFastCommand('帮我点一下停止录屏按钮', 'desktop-steer')).toBeNull()
    expect(
      matchVoiceFastCommand('please click the stop button on the top right', 'desktop-steer')
    ).toBeNull()
    expect(
      matchVoiceFastCommand('please click the stop recording button', 'desktop-steer')
    ).toBeNull()
  })
})
