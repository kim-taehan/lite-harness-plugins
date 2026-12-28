// SQL 튜닝 도구 5개 (#1051) — DB 와 상관없는 부분: 인자 검사 · 문장 검사 · 시간 제한 · 결과 글. DB 일은 어댑터가 한다.
// 실제 데이터 행은 query 만 돌려준다(승인은 엔진 권한 규칙이 매번 묻는다 — README)

import { bindsFor, checkReadOnly } from './guard.ts'
import { buildMeta, gitignoreHint, hiddenValues, LINE_MAX, parseReport, removeReport, renderReport, writeReport } from './report.ts'
import type { Adapter, Binds, CapturedSql, ImpactInfo, Plan, PlanStep, RunStats, TableInfo, TopBy, TopQuery } from './types.ts'

export interface ToolResult {
  text: string
  isError?: boolean
}

export interface Tool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run(args: Record<string, unknown>): Promise<ToolResult>
}

export interface ToolOptions {
  rowLimit: number
  timeoutMs: number
  /** 이만큼(ms) 도구 호출이 없으면 DB 연결을 닫는다 — 다음 호출에서 다시 잇는다. 0 이면 닫지 않는다 */
  idleMs?: number
  /** 쉬면 끊기에서 부른다 — 어댑터의 close */
  onIdle?: () => Promise<void>
  /** 도구 호출을 한 줄로 세운다 (기본 true) — 연결이 하나일 때. 풀(연결 여럿)이면 false 로 동시에 돈다 */
  serial?: boolean
  /** compare 가 한 번 실행에서 읽을 최대 행 수 */
  compareRows?: number
  /** report 도구 — 결과서를 쓸 프로젝트 폴더(기본 작업 폴더) · 접속 주소들(결과서에서 비밀번호 · 호스트 · 계정을 지우는 데) · 시계(시험용) */
  report?: { cwd?: string; databaseUrl?: string; databaseUrls?: readonly string[]; now?: () => Date }
}

/** 이름 붙은 연결들 (연결 여러 개) — 연결마다 어댑터 · 한 줄 세우기 · 쉬면 닫기가 따로다 */
export interface Connections {
  /** AI 가 고르는 이름 — 둘 이상이면 도구의 connection 인자가 필수 */
  names: readonly string[]
  adapter(name: string): Promise<Adapter>
  /** 쉬면 끊기 — 그 연결만 닫는다 */
  close?(name: string): Promise<void>
}

/** compare 한 번에 넣을 수 있는 바인드 묶음 수 */
export const MAX_COMPARE_SETS = 5

const SQL_ARG = { type: 'string', description: 'One SELECT or WITH statement.' }
const BINDS_ARG = { description: 'Bind values — an array for positional (:1, :2) or an object for named (:name) placeholders.', anyOf: [{ type: 'array' }, { type: 'object' }] }

const RUN_SIDE = {
  type: 'object',
  properties: { rows: { type: 'number', description: 'Row count from compare.' }, checksum: { type: 'string', description: 'Checksum text from compare, as printed.' }, ms: { type: 'number', description: 'Milliseconds from compare.' }, buffers: { type: 'number', description: 'Buffers from compare, as printed. Always copy them when compare printed them — they are the main measure on Oracle.' }, disk: { type: 'number', description: 'Disk reads (blocks) from compare, as printed. Copy when printed, also 0.' }, pga_kb: { type: 'number', description: 'pga from compare in KB. Copy when printed, also 0.' }, temp_kb: { type: 'number', description: 'temp from compare in KB. Copy when printed, also 0.' } },
  required: ['rows', 'checksum', 'ms'],
}
const PLAN_SIDE = { type: 'object', properties: { op: { type: 'string', description: 'Plan operation as printed, e.g. TABLE ACCESS FULL ORDERS.' }, detail: { type: 'string', description: 'Rows and cost as printed, e.g. "1,800,000 rows, cost 3,940".' } }, required: ['op'] }
const LEVEL_NOTE = (what: string) => ({ type: 'object', description: what, properties: { level: { type: 'string', enum: ['low', 'medium', 'high', 'unknown'] }, note: { type: 'string', description: 'Numbers from impact_check only.' } }, required: ['level', 'note'] })

const LINE = (what: string) => ({ type: 'string', maxLength: LINE_MAX, description: `${what} One plain sentence, at most ${LINE_MAX} characters, no line break, no markdown.` })

const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['ok', 'hold', 'keep'], description: "'ok' = use the candidate: every compare set returned the same result and it is clearly faster (time or buffers down 20% or more) without paying with more buffers, disk, temp or PGA. 'keep' = keep the original SQL: the candidate is correct but not worth changing the code for — a normal, valid result; causes (why it stays) are required, and an index proposal for the original SQL may still be given. 'hold' = the candidate is wrong (results differ, or a condition combination got worse); causes are required." },
    target: { type: 'string', description: 'What was tuned, e.g. OrderMapper.selectRecentOrders.' },
    kind: { type: 'string', description: 'e.g. "MyBatis mapper", "JPA @Query", "SQL".' },
    project: { type: 'string' },
    db: { type: 'string', enum: ['oracle'] },
    schema: { type: 'string' },
    source: { type: 'object', description: 'Where the SQL came from, project-relative.', properties: { file: { type: 'string' }, line: { type: 'number' } }, required: ['file'] },
    original_sql: { type: 'string', description: 'The original SQL, exactly as tuned. The report shows it; the server builds the line diff.' },
    candidate_sql: { type: 'string', description: 'The rewritten (or hinted) SQL. Use bind variables, not literals with personal data — SQL text is shown as is.' },
    conclusion: LINE('Shown first, beside the verdict: the result in one sentence, e.g. "SQL 문제가 아니라 데이터 분포 문제라, SQL 을 고쳐서는 빨라지지 않습니다."'),
    causes: { type: 'array', maxItems: 3, items: LINE('One cause per line.'), description: "Why it was slow (or why the candidate is held), one thing per line, at most 3. Required when verdict is 'hold' (what went wrong, and what you could not check) or 'keep' (why the original SQL stays)." },
    tried: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      description: 'One line per method you looked at: ① rewrite ② hint ③ index ④ structure (split, merge, normalizing — the split and structure check of your answer; always include it). Each step at most once.',
      items: {
        type: 'object',
        properties: {
          step: { type: 'string', enum: ['rewrite', 'hint', 'index', 'structure'] },
          result: { type: 'string', enum: ['not_applicable', 'no_effect', 'exists', 'proposed', 'improved', 'check'], description: 'not_applicable = does not fit this query; no_effect = tried, no gain; exists = already in place; proposed = proposal only (index, structure); improved = measured gain; check = needs a check you could not do.' },
          note: LINE('Why, with the one number that shows it.'),
        },
        required: ['step', 'result', 'note'],
      },
    },
    next: { type: 'array', maxItems: 3, items: LINE('One action per line.'), description: 'What the user should do next, at most 3 lines. Omit when there is nothing to do.' },
    diff_note: { type: 'string', description: 'One or two sentences: what changed and why it is the same condition.' },
    cost: { type: 'object', description: 'Estimated plan cost from explain (reference only).', properties: { before: { type: 'number' }, after: { type: 'number' } }, required: ['before', 'after'] },
    plan: { type: 'array', description: 'Key plan lines before/after from explain.', items: { type: 'object', properties: { what: { type: 'string', description: 'e.g. "how orders is read"' }, before: PLAN_SIDE, after: PLAN_SIDE, changed: { type: 'boolean', description: 'Default: true when before and after differ.' } }, required: ['what', 'before', 'after'] } },
    plan_full: { type: 'object', description: 'Whole explain output of each query, as printed.', properties: { before: { type: 'string' }, after: { type: 'string' } }, required: ['before', 'after'] },
    compare: {
      type: 'array',
      description: 'One item per compare bind set (at most 20 — with several condition combinations keep the sets you ran per combination small), copied from the compare result. No data rows. String bind values are shown only by length in the report; do not put personal data in label.',
      items: { type: 'object', properties: { label: { type: 'string', description: 'Short description of the set, e.g. "last 7 days, paid".' }, binds: { description: 'The bind values you passed to compare (array or object).', anyOf: [{ type: 'array' }, { type: 'object' }] }, original: RUN_SIDE, candidate: RUN_SIDE, partial: { type: 'boolean', description: 'True when compare stopped at the row cap.' } }, required: ['label', 'original', 'candidate'] },
    },
    combinations: {
      type: 'array',
      description: 'Dynamic SQL only: one item per condition combination you checked, with how the fix did on it. Any "worse" means verdict must be hold.',
      items: { type: 'object', properties: { label: { type: 'string', description: 'The combination, e.g. "all conditions" or "date only".' }, result: { type: 'string', enum: ['better', 'same', 'worse'] }, note: { type: 'string' } }, required: ['label', 'result'] },
    },
    index: {
      type: 'object',
      description: "Index proposal. Proposal only — nothing was created. With 'ok' it is dropped unless effect_verified (stop at the rewrite when it already clears the bar). With 'keep' it is for the original SQL. With 'hold' set for: 'original' to keep an index for the original SQL.",
      properties: { ddl: { type: 'string' }, for: { type: 'string', enum: ['original', 'rewrite'], description: "Which SQL the index serves. Required with verdict 'hold'." }, write_load: LEVEL_NOTE('Write volume from impact_check.'), other_queries: LEVEL_NOTE('Other recorded queries and overlapping indexes from impact_check.'), effect_verified: { type: 'boolean', description: 'true only if you measured the effect. An index that does not exist cannot be measured, so normally false.' }, effect_note: { type: 'string' } },
      required: ['ddl', 'write_load', 'other_queries', 'effect_verified'],
    },
    standard: { type: 'object', description: 'The company SQL standard you used. Omit when none is installed — the report then says "no standard verdict".', properties: { file: { type: 'string' }, rules_total: { type: 'number' } }, required: ['file'] },
    rules: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, status: { type: 'string', enum: ['applied', 'already', 'failed', 'not_fixed'], description: 'applied = the rewrite follows it; already = original already followed it; failed = applied but results changed; not_fixed = original violates it, not fixed.' }, where: { type: 'string' } }, required: ['id', 'text', 'status'] } },
    limits: { type: 'array', items: { type: 'string' }, description: 'Extra limits beyond the standard ones the report adds.' },
    unknown: { type: 'array', items: { type: 'string' }, description: 'What you could not check.' },
    estimates: { type: 'array', items: { type: 'string' }, description: 'Anything you estimated instead of measuring, with the reason. Shown with an "estimate" label.' },
  },
  required: ['verdict', 'target', 'db', 'original_sql', 'candidate_sql', 'conclusion', 'tried', 'compare'],
}

function fail(text: string): ToolResult {
  return { text, isError: true }
}

/** 기한 안에 끝나지 않으면 던진다 — DB 쪽 제한(어댑터)과 별개로, 응답 없는 접속에도 도구가 돌아온다 */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${Math.round(ms / 1000)}s.`)), ms)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

const num = (value: number | undefined): string => (value === undefined ? '-' : value.toLocaleString('en-US'))

/** 자기 비용 = 비용 − 자식들 비용 — 가장 큰 단계가 병목 후보. 비용이 없는 자식(FILTER · COUNT 등)은 그 아래 비용으로 본다 */
export function hottestStep(steps: PlanStep[]): PlanStep | undefined {
  const childrenOf = (id: number): PlanStep[] => steps.filter((other) => other.parentId === id)
  const effective = (step: PlanStep): number => step.cost ?? childrenOf(step.id).reduce((sum, child) => sum + effective(child), 0)
  let best: { step: PlanStep; self: number } | undefined
  // 맨 위(SELECT STATEMENT)는 후보에서 뺀다 — 그 자기 비용은 행마다 도는 스칼라 서브쿼리 같은 반복 실행이라 단계 하나가 아니다(formatPlan 이 따로 적는다)
  const candidates = steps.length > 1 ? steps.filter((step) => step.parentId !== null) : steps
  for (const step of candidates) {
    if (step.cost === undefined) continue
    const children = childrenOf(step.id).reduce((sum, child) => sum + effective(child), 0)
    const self = step.cost - children
    if (!best || self > best.self) best = { step, self }
  }
  return best?.step
}

/** 맨 위 단계의 자기 비용 — 자식 비용보다 크게 남으면 행마다 반복되는 일(스칼라 서브쿼리 등)이 있다는 뜻 */
export function rootRepeatedCost(steps: PlanStep[]): number | undefined {
  const root = steps.find((step) => step.parentId === null)
  if (!root?.cost || steps.length < 2) return undefined
  const own = root.cost - steps.filter((step) => step.parentId === root.id).reduce((sum, child) => sum + (child.cost ?? 0), 0)
  return own > root.cost * 0.2 ? own : undefined
}

export function formatPlan(plan: Plan, title: string): string {
  const hot = hottestStep(plan.steps)
  const repeated = rootRepeatedCost(plan.steps)
  const lines = [title]
  if (plan.steps.length) {
    for (const step of plan.steps) {
      const parts = [`${'  '.repeat(step.depth)}${step.id}. ${step.operation}${step.object ? ` ${step.object}` : ''}`, `cost=${num(step.cost)}`, `rows=${num(step.rows)}`]
      if (step.actualRows !== undefined) parts.push(`actual_rows=${num(step.actualRows)}`)
      if (step.actualMs !== undefined) parts.push(`actual_ms=${step.actualMs}`)
      const note = step === hot ? '   <-- largest own cost' : step.parentId === null && repeated !== undefined ? `   <-- ${num(repeated)} of this is repeated per-row work (e.g. scalar subqueries), not one step` : ''
      lines.push(`${parts.join('  ')}${note}`)
      if (step.access) lines.push(`${'  '.repeat(step.depth)}   access: ${step.access}`)
      if (step.filter) lines.push(`${'  '.repeat(step.depth)}   filter: ${step.filter}`)
    }
  }
  if (plan.text) lines.push('', plan.text)
  return lines.join('\n')
}

export function formatTable(info: TableInfo): string {
  if (info.view) {
    return [
      `View ${info.schema}.${info.name} — a view has no statistics or indexes of its own; call table_info on its base tables.`,
      `Base tables: ${info.view.bases.length ? info.view.bases.join(', ') : '(unknown)'}`,
      '',
      'Definition:',
      info.view.text,
    ].join('\n')
  }
  const lines = [`Table ${info.schema}.${info.name} — rows=${num(info.rows)} blocks=${num(info.blocks)} last_analyzed=${info.lastAnalyzed ?? 'never'}`, '', 'Columns (name type null distinct nulls):']
  for (const column of info.columns) lines.push(`- ${column.name} ${column.type} ${column.nullable ? 'NULL' : 'NOT NULL'} ${num(column.distinct)} ${column.nulls ?? '-'}`)
  lines.push('', 'Indexes:')
  if (!info.indexes.length) lines.push('- (none)')
  for (const index of info.indexes) lines.push(`- ${index.name} (${index.columns.join(', ')})${index.unique ? ' UNIQUE' : ''}${index.status ? ` ${index.status}` : ''}${index.clusteringFactor !== undefined ? ` clustering_factor=${num(index.clusteringFactor)}` : ''}`)
  if (info.constraints.length) {
    lines.push('', 'Constraints:')
    for (const constraint of info.constraints) lines.push(`- ${constraint.name} ${constraint.type} (${constraint.columns.join(', ')})`)
  }
  return lines.join('\n')
}

export function formatTop(queries: TopQuery[], by: TopBy): string {
  if (!queries.length) return 'No queries recorded yet.'
  const lines = [`Top ${queries.length} queries by ${by} (mean_ms total_ms executions sql):`]
  for (const query of queries) lines.push(`- ${query.meanMs.toFixed(1)} ${Math.round(query.totalMs)} ${query.executions} | ${query.sql.replace(/\s+/g, ' ').slice(0, 300)}`)
  return lines.join('\n')
}

export function formatImpact(info: ImpactInfo): string {
  const lines = [`Impact check for ${info.schema}.${info.name} — what else depends on this table before adding or changing an index:`, '']
  if (info.writes) lines.push(`Writes since ${info.writes.since ?? 'unknown'}: inserts=${num(info.writes.inserts)} updates=${num(info.writes.updates)} deletes=${num(info.writes.deletes)} — every new index adds work to each of these.`, '')
  lines.push(`Recorded queries using this table (${info.queries.length}, slowest first — kind mean_ms executions sql):`)
  if (!info.queries.length) lines.push('- (none recorded — the workload is unknown; say so instead of assuming the index is harmless)')
  for (const query of info.queries) lines.push(`- ${query.kind} ${query.meanMs.toFixed(1)} ${query.executions} | ${query.sql.replace(/\s+/g, ' ').slice(0, 200)}`)
  if (info.indexUsage) {
    lines.push('', 'Existing index usage:')
    for (const index of info.indexUsage) lines.push(`- ${index.name} uses=${num(index.uses)}${index.lastUsed ? ` last_used=${index.lastUsed}` : ''}`)
  }
  lines.push('', 'Before proposing: explain the SELECTs above that filter or sort on the new index columns, check whether an existing index becomes redundant, and weigh the write volume.')
  return lines.join('\n')
}

export function formatCaptured(found: CapturedSql[], fragment: string): string {
  if (!found.length) return `No recorded SQL contains "${fragment}". Run the screen or feature once so the database records it, or check the spelling (table names are matched as written in the SQL).`
  const lines = [`Recorded SQL containing "${fragment}" (${found.length}, slowest first). This is the SQL the application actually sent:`]
  for (const item of found) {
    lines.push('', `[${item.id}] executions=${item.executions} mean_ms=${item.meanMs.toFixed(1)}`, item.sql.trim())
    if (item.binds) for (const bind of item.binds) lines.push(`  bind ${bind.name} (${bind.type}) = ${bind.value ?? '(not captured)'}${bind.captured ? ` @${bind.captured}` : ''}`)
  }
  lines.push('', 'Bind values (Oracle) are samples taken when the cursor was first run and about every 15 minutes — use them as one real value in compare, alongside rare and empty ones.')
  return lines.join('\n')
}

/** compare 가 바인드 묶음마다 재는 횟수 — 데우기 뒤 번갈아 이만큼, 중앙값을 낸다(홀수) */
export const COMPARE_ROUNDS = 3

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!

/** 못 읽을 수 있는 지표(V$ 권한이 없을 때) — 모든 회에 있을 때만 값으로 친다 */
const OPTIONAL_METRICS = ['buffers', 'disk', 'pgaKb', 'tempKb'] as const

/** 같은 쿼리를 여러 번 잰 값 하나로 — 시간 · 지표는 중앙값, 결과가 회마다 다르면 unstable */
function summarize(runs: RunStats[]): RunStats {
  const last = { ...runs[runs.length - 1]! }
  for (const key of OPTIONAL_METRICS) {
    if (runs.every((run) => run[key] !== undefined)) last[key] = median(runs.map((run) => run[key]!))
    else delete last[key]
  }
  const unstable = runs.some((run) => run.checksum !== last.checksum || run.rows !== last.rows)
  return { ...last, ms: median(runs.map((run) => run.ms)), ...(unstable && { unstable }) }
}

/** 데우기 한 번씩(재지 않음) → 번갈아(원래 먼저 · 후보 먼저) COMPARE_ROUNDS 번 → 중앙값. 먼저 돈 쪽만 하드 파스 · 디스크 읽기를 떠안지 않게 */
async function measureBoth(db: Adapter, original: { sql: string; binds: Binds | undefined }, candidate: { sql: string; binds: Binds | undefined }, cap: number): Promise<{ original: RunStats; candidate: RunStats }> {
  // 드라이버가 넘긴 바인드 객체를 바꿀 수 있어 실행마다 새 사본
  const run = (side: { sql: string; binds: Binds | undefined }) => db.measure(side.sql, side.binds === undefined ? undefined : structuredClone(side.binds), cap)
  await run(original)
  await run(candidate)
  const originalRuns: RunStats[] = []
  const candidateRuns: RunStats[] = []
  for (let round = 0; round < COMPARE_ROUNDS; round++) {
    if (round % 2 === 0) {
      originalRuns.push(await run(original))
      candidateRuns.push(await run(candidate))
    } else {
      candidateRuns.push(await run(candidate))
      originalRuns.push(await run(original))
    }
  }
  return { original: summarize(originalRuns), candidate: summarize(candidateRuns) }
}

export interface CompareRow {
  label: string
  original: RunStats
  candidate: RunStats
}

const stat = (run: RunStats): string => `${num(run.rows)}${run.partial ? '+' : ''} rows · ${run.ms}ms${run.buffers !== undefined ? ` · ${num(run.buffers)} buffers` : ''}${run.disk !== undefined ? ` · ${num(run.disk)} disk` : ''}${run.pgaKb !== undefined ? ` · pga ${run.pgaKb}KB` : ''}${run.tempKb !== undefined ? ` · temp ${run.tempKb}KB` : ''}${run.checksum ? ` · sum ${run.checksum.slice(0, 8)}` : ''}`

export function formatCompare(rows: CompareRow[]): string {
  const lines = ['Comparison (both queries were executed; rows discarded, only counts and checksums kept):', '', 'binds | original | candidate | same result']
  for (const row of rows) {
    const same = row.original.checksum === row.candidate.checksum && row.original.rows === row.candidate.rows
    const reordered = same && row.original.ordered !== undefined && row.candidate.ordered !== undefined && row.original.ordered !== row.candidate.ordered
    lines.push(`${row.label} | ${stat(row.original)} | ${stat(row.candidate)} | ${same ? (reordered ? 'yes (order differs)' : 'yes') : 'NO'}${row.original.partial || row.candidate.partial ? ' (partial — row cap reached)' : ''}`)
  }
  const differ = rows.some((row) => row.original.checksum !== row.candidate.checksum || row.original.rows !== row.candidate.rows)
  // 열 목록이 다르면(예: 원래 쪽에만 ROWNUM 별칭 RN) 값이 같아도 체크섬이 다르다 — 이유를 알려 준다 (#1074)
  const columns = rows.map((row) => [row.original.columns, row.candidate.columns]).find(([a, b]) => a && b && a.join(',') !== b.join(','))
  if (differ && columns) {
    const [a, b] = columns as [string[], string[]]
    const only = (x: string[], y: string[]) => x.filter((name) => !y.includes(name))
    lines.push('', `NOTE: the column lists differ — only in original: ${only(a, b).join(', ') || '(none)'}; only in candidate: ${only(b, a).join(', ') || '(none)'}${only(a, b).length + only(b, a).length === 0 ? ' (same names, different order)' : ''}. The checksum covers every column in order, so results can never match. Select the same columns in the same order in both (e.g. wrap both as SELECT <same columns> FROM (...)) and compare again.`)
  }
  if (differ) lines.push('', 'WARNING: results differ for at least one bind set — the candidate is not equivalent. Do not propose it as is.')
  if (rows.some((row) => row.original.unstable || row.candidate.unstable)) lines.push('', 'WARNING: a query returned different results on repeated runs with the same binds (for example ROWNUM or paging without a unique ORDER BY, or SYSDATE). The result check cannot be trusted until that query is deterministic.')
  if (rows.some((row) => row.original.partial || row.candidate.partial)) lines.push('', 'NOTE: a run stopped at the row cap, so the result check covers only the first rows. Do not accept the candidate on a partial set: pick binds that return fewer rows, or say so in limits.')
  if (rows.some((row) => row.original.ordered !== undefined && row.candidate.ordered !== undefined && row.original.ordered !== row.candidate.ordered && row.original.checksum === row.candidate.checksum)) lines.push('', 'NOTE: same rows, different row order. This matters when the query has ORDER BY or paging — then the candidate is not equivalent.')
  lines.push('', `Each query ran once to warm up (not measured), then ${COMPARE_ROUNDS} times alternating which runs first; every number is the median. Timings include fetching all rows; buffers are the steadier measure. disk = blocks read from disk even after the warm-up (0 = served from cache), pga = sort/hash memory, temp = spilled to disk (0 = fitted in memory).`)
  return lines.join('\n')
}

function bindsOf(args: Record<string, unknown>): Binds | undefined | 'invalid' {
  const binds = args['binds']
  if (binds === undefined || binds === null) return undefined
  if (typeof binds !== 'object') return 'invalid'
  return binds as Binds
}

/** 이름 없는 연결 하나(어댑터 함수만 준 때) — 도구에 connection 인자가 없다 */
const SINGLE = ''

export function createTools(source: (() => Promise<Adapter>) | Connections, options: ToolOptions): Tool[] {
  const connections: Connections =
    typeof source === 'function' ? { names: [], adapter: () => source(), ...(options.onIdle && { close: () => options.onIdle!() }) } : source
  const names = connections.names
  // 연결마다: 접속이 하나면 도구 호출을 한 줄로 세운다 — 모델이 도구를 동시에 부르면 한 트랜잭션에 문장이 섞인다(ORA-01453)
  // 쉬면 끊기 — 한 번 쓴 서버가 연결을 하루 종일 쥐지 않게. 마지막 호출이 끝난 뒤부터 센다
  const lanes = new Map<string, { line: Promise<unknown>; idle?: ReturnType<typeof setTimeout> }>()
  const laneOf = (name: string) => {
    let lane = lanes.get(name)
    if (!lane) lanes.set(name, (lane = { line: Promise.resolve() }))
    return lane
  }
  const armIdle = (name: string): void => {
    const lane = laneOf(name)
    clearTimeout(lane.idle)
    if (!options.idleMs || !connections.close) return
    lane.idle = setTimeout(() => {
      lane.line = lane.line.then(() => connections.close?.(name)).catch(() => undefined)
    }, options.idleMs)
    lane.idle.unref?.()
  }
  // runs — work 안에서 쿼리를 몇 번 실행하나. 타임아웃은 실행 한 번마다라 그만큼 늘린다(compare 의 데우기 · 반복)
  const timed = <T>(name: string, work: (db: Adapter) => Promise<T>, runs = 1): Promise<T> => {
    const lane = laneOf(name)
    clearTimeout(lane.idle)
    // 풀이 있으면 연결 하나를 빌려 그 안에서 (한 호출의 문장들은 한 연결 · 한 트랜잭션)
    const exec = (): Promise<T> => withTimeout(connections.adapter(name).then((db) => (db.run ? db.run(() => work(db)) : work(db))), options.timeoutMs * runs)
    const run = options.serial === false ? exec() : lane.line.then(exec)
    if (options.serial !== false) lane.line = run.catch(() => undefined)
    void run.finally(() => armIdle(name)).catch(() => undefined)
    return run
  }

  // connection 인자 — 연결이 둘 이상이면 필수(엉뚱한 DB 로 가지 않게), 하나면 생략해도 그 연결
  const connectionArg = names.length > 0 ? { connection: { type: 'string', enum: [...names], description: `Which database connection to use: ${names.join(', ')}. Pick it from the mapper or what the user said; ask when unsure.` } } : {}
  const withConnection = <S extends { properties: Record<string, unknown>; required?: string[] }>(schema: S) => ({
    ...schema,
    properties: { ...schema.properties, ...connectionArg },
    ...((schema.required || names.length > 1) && { required: [...(schema.required ?? []), ...(names.length > 1 ? ['connection'] : [])] }),
  })
  /** 인자에서 연결 이름 — 못 고르면 오류 글 */
  const pick = (args: Record<string, unknown>): { name: string } | { error: string } => {
    if (names.length === 0) return { name: SINGLE }
    const given = args['connection']
    if (given === undefined || given === null || given === '') return names.length === 1 ? { name: names[0]! } : { error: `Choose a connection: ${names.join(', ')}.` }
    if (typeof given !== 'string' || !names.includes(given)) return { error: `Unknown connection "${String(given)}". Choose one of: ${names.join(', ')}.` }
    return { name: given }
  }
  /** DB 를 쓰는 도구 — 연결을 고른 뒤 몸을 부른다 */
  const onConnection =
    (body: (args: Record<string, unknown>, name: string) => Promise<ToolResult>) =>
    async (args: Record<string, unknown>): Promise<ToolResult> => {
      const picked = pick(args)
      return 'error' in picked ? fail(picked.error) : body(args, picked.name)
    }

  return [
    {
      name: 'explain',
      description:
        'Show the estimated execution plan of a SELECT without running it: each step with operation, object, cost, estimated rows and access/filter predicates. The step with the largest own cost is marked. Use this first when tuning a query.',
      inputSchema: withConnection({ type: 'object', properties: { sql: SQL_ARG }, required: ['sql'] }),
      run: onConnection(async (args, name) => {
        const checked = checkReadOnly(args['sql'])
        if (!checked.ok) return fail(checked.reason)
        return { text: formatPlan(await timed(name, (db) => db.explain(checked.sql)), 'Estimated plan (not executed):') }
      }),
    },
    {
      name: 'table_info',
      description:
        'Describe a table for tuning: row count, blocks, last statistics time, columns with distinct/null counts, indexes (columns, unique, status, clustering factor) and constraints. For a view, returns its definition and base tables. Returns no table data.',
      inputSchema: withConnection({ type: 'object', properties: { table: { type: 'string' }, schema: { type: 'string', description: 'Owner/schema. Defaults to the connected user.' } }, required: ['table'] }),
      run: onConnection(async (args, name) => {
        const table = args['table']
        const schema = args['schema']
        if (typeof table !== 'string' || !table.trim()) return fail('table is required.')
        if (schema !== undefined && typeof schema !== 'string') return fail('schema must be a string.')
        const info = await timed(name, (db) => db.tableInfo(table.trim(), schema?.trim() || undefined))
        return info ? { text: formatTable(info) } : fail(`Table not found or not visible: ${schema ? `${schema}.` : ''}${table}`)
      }),
    },
    {
      name: 'top_queries',
      description: "List the queries recorded by the database (GV$SQLAREA — every RAC instance, the same SQL summed). by: 'elapsed' = slowest per run, 'total' = most total time (executions × mean — the overall load), 'cpu' = most total CPU, 'executions' = most frequent.",
      inputSchema: withConnection({ type: 'object', properties: { by: { type: 'string', enum: ['elapsed', 'total', 'cpu', 'executions'], default: 'elapsed' }, limit: { type: 'number', default: 10 } } }),
      run: onConnection(async (args, name) => {
        const by = (args['by'] ?? 'elapsed') as TopBy
        if (!['elapsed', 'total', 'cpu', 'executions'].includes(by)) return fail('by must be elapsed, total, cpu or executions.')
        const limit = Math.min(Math.max(Math.trunc(Number(args['limit'] ?? 10)) || 10, 1), 50)
        return { text: formatTop(await timed(name, (db) => db.topQueries(by, limit)), by) }
      }),
    },
    {
      name: 'runtime_plan',
      description:
        'RUN the SELECT for real and show the actual plan with real row counts and timings. Rows are read and discarded, not returned. Use only after explain, when estimates are not enough — the user approves each call.',
      inputSchema: withConnection({ type: 'object', properties: { sql: SQL_ARG, binds: BINDS_ARG }, required: ['sql'] }),
      run: onConnection(async (args, name) => {
        const checked = checkReadOnly(args['sql'])
        if (!checked.ok) return fail(checked.reason)
        const binds = bindsOf(args)
        if (binds === 'invalid') return fail('binds must be an array or an object.')
        return { text: formatPlan(await timed(name, (db) => db.runtimePlan(checked.sql, bindsFor(checked.sql, binds))), 'Actual plan (the query was executed, results discarded):') }
      }),
    },
    {
      name: 'impact_check',
      description:
        'Before proposing a new or changed index on a table: list the other recorded queries that use the table (SELECT and DML), the write volume, and how existing indexes are used. Use it so the fix for one query does not slow down others.',
      inputSchema: withConnection({ type: 'object', properties: { table: { type: 'string' }, schema: { type: 'string' }, limit: { type: 'number', default: 15 } }, required: ['table'] }),
      run: onConnection(async (args, name) => {
        const table = args['table']
        const schema = args['schema']
        if (typeof table !== 'string' || !table.trim()) return fail('table is required.')
        if (schema !== undefined && typeof schema !== 'string') return fail('schema must be a string.')
        const limit = Math.min(Math.max(Math.trunc(Number(args['limit'] ?? 15)) || 15, 1), 50)
        const info = await timed(name, (db) => db.impact(table.trim(), schema?.trim() || undefined, limit))
        return info ? { text: formatImpact(info) } : fail(`Table not found or not visible: ${schema ? `${schema}.` : ''}${table}`)
      }),
    },
    {
      name: 'captured_sql',
      description:
        'Find the SQL the application actually sent to the database (MyBatis, JPA/Hibernate, JDBC) by a fragment such as a table name or a distinctive part of the query. Returns the exact SQL text, execution counts and, on Oracle, sampled bind values. Use it to get the real SQL behind a mapper or repository method instead of guessing.',
      inputSchema: withConnection({ type: 'object', properties: { contains: { type: 'string', description: 'Table name or SQL fragment (case-insensitive), at least 3 characters.' }, limit: { type: 'number', default: 5 } }, required: ['contains'] }),
      run: onConnection(async (args, name) => {
        const fragment = args['contains']
        if (typeof fragment !== 'string' || fragment.trim().length < 3) return fail('contains must be at least 3 characters.')
        const limit = Math.min(Math.max(Math.trunc(Number(args['limit'] ?? 5)) || 5, 1), 20)
        return { text: formatCaptured(await timed(name, (db) => db.captured(fragment.trim(), limit)), fragment.trim()) }
      }),
    },
    {
      name: 'compare',
      description: `RUN the original query and a rewritten/hinted candidate for real, per bind set: one unmeasured warm-up each, then ${COMPARE_ROUNDS} runs alternating the order, reporting the median (up to ${MAX_COMPARE_SETS} sets; pick values from the statistics — a frequent value, a rare one, one with no rows, and NULL or a boundary value when the rewrite touches NVL, OR or a range). Returns row counts, timings, buffers (Oracle) and whether the results are identical (Oracle also flags a different row order). Rows are not returned. The user approves each call.`,
      inputSchema: withConnection({
        type: 'object',
        properties: {
          original: SQL_ARG,
          candidate: SQL_ARG,
          binds_list: { type: 'array', items: BINDS_ARG, description: 'Bind sets to run both queries with — one set may name every placeholder of both queries; each query gets only the binds it uses. Omit when the queries have no bind variables.' },
        },
        required: ['original', 'candidate'],
      }),
      run: onConnection(async (args, name) => {
        const original = checkReadOnly(args['original'])
        if (!original.ok) return fail(`original: ${original.reason}`)
        const candidate = checkReadOnly(args['candidate'])
        if (!candidate.ok) return fail(`candidate: ${candidate.reason}`)
        const list = args['binds_list'] ?? [undefined]
        if (!Array.isArray(list) || list.length === 0) return fail('binds_list must be a non-empty array.')
        if (list.length > MAX_COMPARE_SETS) return fail(`At most ${MAX_COMPARE_SETS} bind sets.`)
        if (list.some((binds) => binds !== undefined && (typeof binds !== 'object' || binds === null))) return fail('Each bind set must be an array or an object.')
        const cap = options.compareRows ?? 100_000
        const rows: CompareRow[] = []
        for (const binds of list as (Binds | undefined)[]) {
          const label = binds === undefined ? '(none)' : JSON.stringify(binds)
          // 쿼리마다 그 쿼리에 나오는 바인드만, 새 객체로 (드라이버가 넘긴 객체를 바꾼다)
          const measured = await timed(name, (db) => measureBoth(db, { sql: original.sql, binds: bindsFor(original.sql, binds) }, { sql: candidate.sql, binds: bindsFor(candidate.sql, binds) }, cap), 2 + 2 * COMPARE_ROUNDS)
          rows.push({ label, ...measured })
        }
        return { text: formatCompare(rows) }
      }),
    },
    {
      name: 'report',
      description:
        'Write the final tuning report as one HTML file in the project folder (.litecode/plugins/sql-tuning/reports/<time>/index.html) and return its path. Call it once, on your own without asking, after tuning is finished and at least one candidate was run with compare — unless the user said not to make reports. Fill it only with values from explain, compare and impact_check; label estimates. It never contains passwords, connection details or data rows, and string bind values are reduced to their length. The top of the report is conclusion, causes, tried and next: short lines a reader skims — one thing per line, plain Korean words instead of jargon (값 종류 rather than cardinality), each number once, backticks only around names. Lines that are too long or use markdown are sent back.',
      inputSchema: names.length > 0 ? withConnection(REPORT_SCHEMA) : REPORT_SCHEMA,
      run: onConnection(async (args, name) => {
        // 결과서에는 연결 이름만(주소 · 계정 없음) — 이름 없는 연결 하나면 적지 않는다
        const parsed = parseReport(name ? { ...args, connection: name } : args)
        if (!parsed.ok) return fail(parsed.error)
        const cwd = options.report?.cwd ?? process.cwd()
        const now = options.report?.now?.() ?? new Date()
        const urls = [options.report?.databaseUrl ?? '', ...(options.report?.databaseUrls ?? [])].filter(Boolean)
        const hide = [...new Set(urls.flatMap((url) => hiddenValues(url, parsed.input.schema)))]
        const html = renderReport(parsed.input, { at: now, hide })
        const file = await writeReport(cwd, html, now, (id) => buildMeta(parsed.input, id, now, hide))
        const lines = [`Report written: ${file}`, 'Tell the user this path. It is a local file; open it in a browser (print to PDF if needed).']
        if (parsed.notices.length) lines.push('', ...parsed.notices.map((notice) => `Note: ${notice}`))
        const hint = await gitignoreHint(cwd)
        if (hint) lines.push('', `The report folder \`${hint}\` is not in .gitignore — ask the user whether to add it so reports are not committed (this plugin does not edit .gitignore).`)
        return { text: lines.join('\n') }
      }),
    },
    {
      name: 'delete_report',
      description: 'Panel only (after the user confirmed): delete one saved tuning report folder (.litecode/plugins/sql-tuning/reports/<id>/). Not for the AI — never call it yourself.',
      inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Report folder name, for example 20261110-090333.' } }, required: ['id'] },
      async run(args) {
        try {
          const names = await removeReport(options.report?.cwd ?? process.cwd(), String(args['id'] ?? ''))
          return { text: `Deleted report ${String(args['id'])} (${names.join(', ') || 'empty'}).` }
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error))
        }
      },
    },
    {
      name: 'query',
      description: `Run a read-only SELECT and return at most ${options.rowLimit} rows — for checking data distribution or dictionary views. Prefer explain/table_info; the user approves each call.`,
      inputSchema: withConnection({ type: 'object', properties: { sql: SQL_ARG }, required: ['sql'] }),
      run: onConnection(async (args, name) => {
        const checked = checkReadOnly(args['sql'])
        if (!checked.ok) return fail(checked.reason)
        const result = await timed(name, (db) => db.query(checked.sql, options.rowLimit))
        const lines = [result.columns.join(' | '), ...result.rows.map((row) => row.map((cell) => (cell === null || cell === undefined ? 'NULL' : String(cell))).join(' | '))]
        if (result.truncated) lines.push(`(truncated to ${options.rowLimit} rows)`)
        return { text: lines.join('\n') }
      }),
    },
  ]
}
