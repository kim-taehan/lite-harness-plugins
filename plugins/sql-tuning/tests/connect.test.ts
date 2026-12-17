import { beforeEach, describe, expect, it, vi } from 'vitest'

// 접속 주소 → 어댑터 — Instant Client 폴더를 주면 thick 모드(11g 용)로 한 번만 바꾼다

const driver = vi.hoisted(() => ({
  thin: true,
  initOracleClient: vi.fn((_options: { libDir: string }) => void (driver.thin = false)),
  getConnection: vi.fn(async () => ({ callTimeout: 0, execute: async () => ({ rows: [] }), rollback: async () => undefined, close: async () => undefined })),
  fetchAsString: [] as unknown[],
  fetchAsBuffer: [] as unknown[],
  CLOB: 'CLOB',
  NCLOB: 'NCLOB',
  BLOB: 'BLOB',
}))
vi.mock('oracledb', () => ({ default: driver }))

const { adapterFor } = await import('../server/connect.ts')

describe('adapterFor', () => {
  beforeEach(() => {
    driver.thin = true
    driver.initOracleClient.mockClear()
  })

  it('SQL_TUNING_ORACLE_CLIENT 가 있으면 thick 모드로 — 이미 thick 이면 다시 부르지 않는다', async () => {
    await adapterFor('oracle://tuner:x@db:1521/ORCL', { timeoutMs: 1000, oracleClient: '/opt/instantclient_19_25' }).query('SELECT 1 FROM dual', 1)
    expect(driver.initOracleClient).toHaveBeenCalledWith({ libDir: '/opt/instantclient_19_25' })
    await adapterFor('oracle://tuner:x@db:1521/ORCL', { timeoutMs: 1000, oracleClient: '/opt/instantclient_19_25' }).query('SELECT 1 FROM dual', 1)
    expect(driver.initOracleClient).toHaveBeenCalledTimes(1)
  })

  it('없으면 thin 모드 그대로', async () => {
    await adapterFor('oracle://tuner:x@db:1521/ORCL', { timeoutMs: 1000 }).query('SELECT 1 FROM dual', 1)
    expect(driver.initOracleClient).not.toHaveBeenCalled()
  })
})
