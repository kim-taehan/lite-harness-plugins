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

const { adapterFor, connectionSlots, duplicateNames } = await import('../server/connect.ts')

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

// 연결 여러 개 (0.16.0) — env 의 연결 1(SQL_TUNING_*) · 연결 2~4(SQL_TUNING_CONN<N>_*)를 이름 붙은 연결로

const first = { SQL_TUNING_HOST: 'db.local', SQL_TUNING_PORT: '1522', SQL_TUNING_SERVICE: 'FREEPDB1', SQL_TUNING_USER: 'acct', SQL_TUNING_PASSWORD: 'p@ss' }

describe('connectionSlots', () => {
  it('연결 1 만이면 하나 — 이름이 비면 "연결 1"', () => {
    expect(connectionSlots(first)).toEqual([{ index: 1, name: '연결 1', url: 'oracle://acct:p%40ss@db.local:1522/FREEPDB1', missing: [] }])
  })

  it('RAC 노드 여럿 — 호스트 칸의 쉼표 목록은 공백을 걷어 그대로 주소에 싣는다', () => {
    const slots = connectionSlots({ SQL_TUNING_HOST: ' 10.0.0.1 , 10.0.0.2 ,', SQL_TUNING_PORT: '1531', SQL_TUNING_SERVICE: 'SVC', SQL_TUNING_USER: 'acct', SQL_TUNING_PASSWORD: 'x' })
    expect(slots[0]?.url).toBe('oracle://acct:x@10.0.0.1,10.0.0.2:1531/SVC')
  })

  it('연결 2~ 는 아이디가 있을 때만, 주소 칸이 비면 연결 1 의 주소(포트 포함)를 물려받는다 — 같은 DB 의 다른 계정', () => {
    const slots = connectionSlots({ ...first, SQL_TUNING_NAME: '계정계', SQL_TUNING_CONN2_NAME: '정보계', SQL_TUNING_CONN2_USER: 'info', SQL_TUNING_CONN2_PASSWORD: 'x', SQL_TUNING_CONN2_SCHEMA: 'DW', SQL_TUNING_CONN3_NAME: '빈 칸' })
    expect(slots.map((slot) => slot.name)).toEqual(['계정계', '정보계'])
    expect(slots[1]).toEqual({ index: 2, name: '정보계', url: 'oracle://info:x@db.local:1522/FREEPDB1', schema: 'DW', missing: [] })
  })

  it('연결 2~ 가 호스트를 적으면 그 주소 — 포트는 물려받지 않는다', () => {
    const [, other] = connectionSlots({ ...first, SQL_TUNING_CONN4_HOST: 'dw.local', SQL_TUNING_CONN4_SERVICE: 'DW', SQL_TUNING_CONN4_USER: 'dw' })
    expect(other).toMatchObject({ index: 4, name: '연결 4', url: 'oracle://dw@dw.local/DW' })
  })

  it('DATABASE_URL 이면 그것이 연결 1 이고, 연결 2~ 는 그 주소를 물려받는다', () => {
    const slots = connectionSlots({ DATABASE_URL: 'oracle://a:b@h.local:1521/SVC', SQL_TUNING_CONN2_USER: 'c', SQL_TUNING_CONN2_PASSWORD: 'd' })
    expect(slots.map((slot) => slot.url)).toEqual(['oracle://a:b@h.local:1521/SVC', 'oracle://c:d@h.local:1521/SVC'])
  })

  it('물려받을 주소도 없으면 빈 칸을 연결 2~ 의 키로 알린다', () => {
    const slots = connectionSlots({ SQL_TUNING_CONN2_USER: 'c' })
    expect(slots[0]!.missing).toEqual(['host', 'service', 'user'])
    expect(slots[1]).toMatchObject({ url: '', missing: ['conn2_host', 'conn2_service'] })
  })
})

describe('duplicateNames', () => {
  it('같은 이름이 둘 이상이면 그 이름', () => {
    const slots = connectionSlots({ ...first, SQL_TUNING_NAME: '계정계', SQL_TUNING_CONN2_NAME: '계정계', SQL_TUNING_CONN2_USER: 'b' })
    expect(duplicateNames(slots)).toEqual(['계정계'])
    expect(duplicateNames(connectionSlots(first))).toEqual([])
  })
})
