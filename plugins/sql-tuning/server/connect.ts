// 주소 → 어댑터 (#1051) · env → 주소 (#1086)

/// <reference path="./drivers.d.ts" />
import { OracleAdapter, type OracleDriver } from './adapters/oracle.ts'
import type { Adapter, AdapterOptions } from './types.ts'

/** 주소 → 어댑터 (드라이버는 처음 쓸 때 읽는다) */
export function adapterFor(url: string, options: AdapterOptions): Adapter {
  const scheme = url.split(':', 1)[0]?.toLowerCase()
  if (scheme === 'oracle') {
    return new OracleAdapter(
      async () => {
        const oracledb = (await import('oracledb')).default as unknown as OracleDriver & { fetchAsString: unknown[]; fetchAsBuffer: unknown[]; CLOB: unknown; NCLOB: unknown; BLOB: unknown; thin: boolean; initOracleClient(options: { libDir: string }): void }
        // Oracle 11g 는 thin 모드로 붙지 못한다 — Instant Client(19c) 폴더를 주면 thick 모드로. 한 프로세스에 한 번만 부를 수 있다
        const libDir = options.oracleClient?.trim()
        if (libDir && oracledb.thin) oracledb.initOracleClient({ libDir })
        // LOB 은 값으로 받는다 — LOB 객체는 접속을 물고 있어 체크섬 · 결과 글로 바꿀 수 없다
        oracledb.fetchAsString = [oracledb.CLOB, oracledb.NCLOB]
        oracledb.fetchAsBuffer = [oracledb.BLOB]
        return oracledb
      },
      url,
      options,
    )
  }
  if (!url) throw new Error('No database connection is set. In litecode: 설정 › 기능 › 플러그인 › SQL 튜닝 › [고치기] and enter the development database. Elsewhere: set DATABASE_URL, or SQL_TUNING_HOST · SQL_TUNING_SERVICE · SQL_TUNING_USER · SQL_TUNING_PASSWORD.')
  throw new Error('DATABASE_URL must start with oracle:// (only Oracle is supported)')
}

/** 접속 주소 — DATABASE_URL 이 있으면 그것, 없으면 나눠 받은 env 로 만든다 (#1086).
 *  SQL_TUNING_HOST · SQL_TUNING_PORT · SQL_TUNING_SERVICE(Oracle 서비스) · SQL_TUNING_USER · SQL_TUNING_PASSWORD. Oracle 만 — 옛 SQL_TUNING_DB 는 보지 않는다.
 *  litecode 플러그인은 설정 칸 값을 앱이 이 env 로 넘기고, davis-code 는 {credentials.*} 로 넘긴다 — 비밀번호에 @ · : · / 가 있어도 깨지지 않게 여기서 인코딩한다.
 *  모자라면 빈 글 */
export function databaseUrlFromEnv(env: NodeJS.ProcessEnv): string {
  const direct = env['DATABASE_URL']?.trim()
  if (direct) return direct
  // RAC 처럼 노드가 여럿이면 쉼표로 잇는다 — 드라이버가 앞에서부터 붙어 보고 안 되면 다음으로 넘어간다
  const host = env['SQL_TUNING_HOST']?.split(',').map((part) => part.trim()).filter(Boolean).join(',')
  const user = env['SQL_TUNING_USER']?.trim()
  const service = env['SQL_TUNING_SERVICE']?.trim()
  if (!host || !user || !service) return ''
  const port = env['SQL_TUNING_PORT']?.trim()
  const password = env['SQL_TUNING_PASSWORD'] ?? ''
  const auth = `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ''}`
  const at = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `oracle://${auth}@${at}${port ? `:${port}` : ''}/${encodeURIComponent(service)}`
}

/** 주소를 만들 수 없게 비어 있는 칸 (plugin.json settings 키) — DATABASE_URL 이 있으면 없음 */
export function missingConnectionFields(env: NodeJS.ProcessEnv): string[] {
  if (env['DATABASE_URL']?.trim()) return []
  const missing: string[] = []
  for (const [key, name] of [['host', 'SQL_TUNING_HOST'], ['service', 'SQL_TUNING_SERVICE'], ['user', 'SQL_TUNING_USER']] as const) {
    if (!env[name]?.trim()) missing.push(key)
  }
  return missing
}

/** 연결은 최대 이만큼 — 연결 1 은 위 env, 2~ 는 SQL_TUNING_CONN<N>_* (plugin.json 의 conn<N>_* 칸) */
export const MAX_CONNECTIONS = 4

/** 설정에 적힌 연결 하나 — url 이 없으면 missing 에 빈 칸(plugin.json settings 키) */
export interface ConnectionSlot {
  /** 1 부터 */
  index: number
  name: string
  url: string
  schema?: string
  missing: string[]
}

/** 연결 2~ 의 env 를 연결 1 모양(SQL_TUNING_*)으로 옮긴다 — 주소 칸(호스트 · 포트 · 서비스)이 비면 연결 1 값을 물려받는다(같은 DB 의 다른 계정) */
function slotEnv(env: NodeJS.ProcessEnv, index: number, first: { host?: string; port?: string; service?: string }): NodeJS.ProcessEnv {
  const own = (key: string): string | undefined => env[`SQL_TUNING_CONN${index}_${key}`]?.trim() || undefined
  return {
    SQL_TUNING_HOST: own('HOST') ?? first.host,
    SQL_TUNING_PORT: own('HOST') ? own('PORT') : (own('PORT') ?? first.port),
    SQL_TUNING_SERVICE: own('SERVICE') ?? first.service,
    SQL_TUNING_USER: own('USER'),
    SQL_TUNING_PASSWORD: env[`SQL_TUNING_CONN${index}_PASSWORD`],
  }
}

/** 연결 1 의 주소 칸 — DATABASE_URL 이면 거기서 읽는다 */
function firstAddress(env: NodeJS.ProcessEnv): { host?: string; port?: string; service?: string } {
  const direct = env['DATABASE_URL']?.trim()
  if (direct) {
    try {
      const url = new URL(direct)
      return { host: url.hostname, port: url.port || undefined, service: decodeURIComponent(url.pathname.replace(/^\//, '')) || undefined }
    } catch {
      return {}
    }
  }
  return { host: env['SQL_TUNING_HOST']?.trim() || undefined, port: env['SQL_TUNING_PORT']?.trim() || undefined, service: env['SQL_TUNING_SERVICE']?.trim() || undefined }
}

/** 설정된 연결들 — 연결 1 은 늘 있고(비었으면 missing), 2~ 는 아이디가 있을 때만. 이름이 비면 "연결 N" */
export function connectionSlots(env: NodeJS.ProcessEnv): ConnectionSlot[] {
  const first = firstAddress(env)
  const slots: ConnectionSlot[] = [
    {
      index: 1,
      name: env['SQL_TUNING_NAME']?.trim() || '연결 1',
      url: databaseUrlFromEnv(env),
      ...(env['SQL_TUNING_SCHEMA']?.trim() && { schema: env['SQL_TUNING_SCHEMA'].trim() }),
      missing: missingConnectionFields(env),
    },
  ]
  for (let index = 2; index <= MAX_CONNECTIONS; index++) {
    if (!env[`SQL_TUNING_CONN${index}_USER`]?.trim()) continue
    const own = slotEnv(env, index, first)
    const schema = env[`SQL_TUNING_CONN${index}_SCHEMA`]?.trim()
    slots.push({
      index,
      name: env[`SQL_TUNING_CONN${index}_NAME`]?.trim() || `연결 ${index}`,
      url: databaseUrlFromEnv(own),
      ...(schema && { schema }),
      missing: missingConnectionFields(own).map((key) => `conn${index}_${key}`),
    })
  }
  return slots
}

/** 같은 이름이 둘 이상인 연결 이름 — AI 가 이름으로 고르므로 겹치면 안 된다 */
export function duplicateNames(slots: readonly ConnectionSlot[]): string[] {
  const seen = new Set<string>()
  const twice = new Set<string>()
  for (const { name } of slots) (seen.has(name) ? twice : seen).add(name)
  return [...twice]
}

/** 붙는 곳 한 줄 — `Oracle tuner@127.0.0.1:1521/FREEPDB1`. 비밀번호는 넣지 않는다 */
export function connectionTarget(url: string): string {
  try {
    const parsed = new URL(url)
    return `Oracle ${decodeURIComponent(parsed.username)}@${parsed.host}${decodeURIComponent(parsed.pathname)}`
  } catch {
    return 'DB'
  }
}
