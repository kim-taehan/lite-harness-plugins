// SQL 튜닝 MCP 서버 입구 (#1051, 설계 docs/guide/superpowers/specs/2026-11-02-sql-tuning-design.md) — stdio.
// 접속 주소는 DATABASE_URL 또는 나눠 받은 env(connect.ts databaseUrlFromEnv), Oracle 만(oracle://). 연결은 최대 4개(SQL_TUNING_CONN<N>_* — connectionSlots), 도구의 connection 인자로 고른다.
// 접속은 첫 도구 호출 때 열고 다시 쓰고, 쉬면 닫는다. litecode 는 플러그인의 mcp 선언으로 앱이 띄우고(#1086), davis-code 는 플러그인 MCP 로 띄운다

/// <reference path="./drivers.d.ts" />
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { pathToFileURL } from 'node:url'
import { adapterFor, connectionSlots, connectionTarget, duplicateNames } from './connect.ts'
import { redact, sqlErrorHint } from './guard.ts'
import { createTools } from './tools.ts'
import { serverStatusTool } from './status.ts'
import type { Adapter } from './types.ts'

const intEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback
}

async function main(): Promise<void> {
  const slots = connectionSlots(process.env)
  const duplicates = duplicateNames(slots)
  // 쓸 수 있는 연결 — 칸이 다 있고 이름이 겹치지 않는 것. 겹친 이름은 [연결 확인] 이 알리고 도구에는 올리지 않는다
  const usable = slots.filter((slot) => slot.missing.length === 0 && !duplicates.includes(slot.name))
  const urls = slots.map((slot) => slot.url).filter(Boolean)
  const redactAll = (text: string): string => urls.reduce((out, url) => redact(out, url), text)
  const options = { rowLimit: intEnv('SQL_TUNING_ROW_LIMIT', 50), timeoutMs: intEnv('SQL_TUNING_TIMEOUT_MS', 10_000), compareRows: intEnv('SQL_TUNING_COMPARE_ROWS', 100_000) }
  // Oracle 11g 용 Instant Client 폴더 — 있으면 thick 모드. 프로세스에 한 번만 정하므로 연결마다가 아니라 하나다
  const oracleClient = process.env['SQL_TUNING_ORACLE_CLIENT']?.trim() || undefined
  // 쉬면 연결을 닫는다(기본 5분, 0 이면 닫지 않음) — 연결마다 따로 세고, 어댑터는 다음 호출에서 다시 잇는다
  const idleMs = process.env['SQL_TUNING_IDLE_MS'] === '0' ? 0 : intEnv('SQL_TUNING_IDLE_MS', 300_000)
  // 연결마다 접속 수 (기본 1) — 여럿이면 도구 호출이 접속을 하나씩 빌려 동시에 돈다
  const pool = Math.min(intEnv('SQL_TUNING_POOL', 1), 16)
  // 연결 이름 → 어댑터, 처음 쓸 때 만든다. 쓸 수 있는 연결이 없으면 연결 1(빈 주소)로 — adapterFor 가 무엇을 채울지 알린다
  const adapters = new Map<string, Adapter>()
  const fallback = slots[0]!
  const slotOf = (name: string) => usable.find((slot) => slot.name === name) ?? fallback
  const tools = createTools(
    {
      names: usable.map((slot) => slot.name),
      async adapter(name) {
        const slot = slotOf(name)
        let adapter = adapters.get(slot.name)
        if (!adapter) adapters.set(slot.name, (adapter = adapterFor(slot.url, { ...options, pool, ...(slot.schema && { schema: slot.schema }), ...(oracleClient && { oracleClient }) })))
        return adapter
      },
      async close(name) {
        await adapters.get(slotOf(name).name)?.close()
      },
    },
    { ...options, idleMs, serial: pool <= 1, report: { databaseUrls: urls } },
  )
  // [연결 확인] — 연결마다 query 도구로 SELECT 1 한 번 (시간 제한 · 연결 빌리기를 같이 쓴다)
  const query = tools.find((tool) => tool.name === 'query')!
  tools.push(
    serverStatusTool({
      checks: slots.map((slot) => ({
        name: slot.name,
        missing: slot.missing,
        target: connectionTarget(slot.url),
        ping: async () => {
          if (duplicates.includes(slot.name)) throw new Error('이름이 다른 연결과 겹쳐 쓰지 않습니다 — 이름을 바꿔 주세요')
          const result = await query.run({ sql: 'SELECT 1 FROM DUAL', ...(usable.length > 0 && { connection: slot.name }) })
          if (result.isError) throw new Error(result.text)
        },
      })),
      problems: duplicates.map((name) => `연결 이름이 겹칩니다: ${name} — 연결마다 다른 이름을 적어 주세요.`),
      redact: redactAll,
    }),
  )

  const server = new Server({ name: 'sql-tuning', version: '0.1.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((candidate) => candidate.name === request.params.name)
    if (!tool) return { content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }], isError: true }
    try {
      const result = await tool.run((request.params.arguments ?? {}) as Record<string, unknown>)
      return { content: [{ type: 'text', text: result.text }], ...(result.isError && { isError: true }) }
    } catch (error) {
      const message = redactAll(error instanceof Error ? error.message : String(error))
      const hint = sqlErrorHint(message, tool.name)
      return { content: [{ type: 'text', text: hint ? `${message}\n\n${hint}` : message }], isError: true }
    }
  })

  const shutdown = async (): Promise<void> => {
    await Promise.all([...adapters.values()].map((adapter) => adapter.close().catch(() => undefined)))
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
  process.stdin.on('close', () => void shutdown())
  await server.connect(new StdioServerTransport())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(connectionSlots(process.env).reduce((out, slot) => redact(out, slot.url), message))
    process.exit(1)
  })
}
