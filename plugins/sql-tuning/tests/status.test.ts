import { describe, expect, it } from 'vitest'
import { LeasePool } from '../server/pool.ts'
import { serverStatusTool } from '../server/status.ts'

const target = 'Oracle tuner@127.0.0.1:1521/FREEPDB1'
const redact = (text: string) => text.replaceAll('secret', '***')
const ok = { name: '계정계', missing: [], target, ping: async () => undefined }

// [연결 확인] 도구 server_status (#1232) — 앱이 인자 없이 부르고 글을 그대로 보인다. 연결마다 한 줄, 설정 페이지가 이름으로 나눠 읽는다
describe('serverStatusTool', () => {
  it('칸이 비면 접속하지 않고 연결 이름과 빈 칸 이름을 한 줄로 — 연결 2~ 의 키도 칸 이름으로', async () => {
    let pinged = false
    const tool = serverStatusTool({ redact, checks: [{ name: '연결 1', missing: ['host', 'service', 'user'], target: 'DB', ping: async () => (pinged = true) }, { name: '정보계', missing: ['conn2_host'], target: 'DB', ping: async () => (pinged = true) }] })
    expect(await tool.run({})).toEqual({ text: '연결 1: 연결 정보가 모자랍니다 — 비어 있는 칸: 호스트 · 서비스 이름 · 아이디\n정보계: 연결 정보가 모자랍니다 — 비어 있는 칸: 호스트', isError: true })
    expect(pinged).toBe(false)
  })

  it('붙으면 연결됨 — 붙는 곳과 걸린 시간, 연결마다 한 줄', async () => {
    const result = await serverStatusTool({ redact, checks: [ok, { ...ok, name: '정보계' }] }).run({})
    expect(result.isError).toBeUndefined()
    const lines = result.text.split('\n')
    expect(lines[0]).toMatch(/^계정계: 연결됨 — Oracle tuner@127\.0\.0\.1:1521\/FREEPDB1 \(\d+ms\)$/)
    expect(lines[1]).toMatch(/^정보계: 연결됨 — /)
  })

  it('하나가 안 되면 그 줄만 실패 — 오류 첫 줄, 비밀번호는 지우고 전체는 오류', async () => {
    const bad = { ...ok, name: '정보계', ping: async () => Promise.reject(new Error('ORA-01017: invalid username/password secret\n    at stack')) }
    const result = await serverStatusTool({ redact, checks: [ok, bad] }).run({})
    expect(result.isError).toBe(true)
    expect(result.text.split('\n')[1]).toBe('정보계: 실패 — Oracle tuner@127.0.0.1:1521/FREEPDB1: ORA-01017: invalid username/password ***')
    expect(result.text.split('\n')[0]).toMatch(/^계정계: 연결됨/)
  })

  it('설정 문제(이름 겹침)는 맨 위 줄에 적고 오류로', async () => {
    const result = await serverStatusTool({ redact, checks: [ok], problems: ['연결 이름이 겹칩니다: 계정계'] }).run({})
    expect(result).toMatchObject({ isError: true })
    expect(result.text.split('\n')[0]).toBe('연결 이름이 겹칩니다: 계정계')
  })
})

describe('LeasePool.size', () => {
  it('연 연결 수 — 놀던 것을 닫으면 줄어든다', async () => {
    const pool = new LeasePool(async () => ({}), async () => undefined, 4)
    expect(pool.size()).toBe(0)
    await Promise.all([pool.run(async () => new Promise((resolve) => setTimeout(resolve, 5))), pool.run(async () => new Promise((resolve) => setTimeout(resolve, 5)))])
    expect(pool.size()).toBe(2)
    await pool.close()
    expect(pool.size()).toBe(0)
  })
})
