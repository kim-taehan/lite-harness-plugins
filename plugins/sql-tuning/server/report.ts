// 튜닝 최종 결과서 — index.html 한 파일(외부 CDN · 폰트 · 이미지 · 스크립트 없음), 라이트 · 다크 · 좁은 폭 · 인쇄.
// 입력은 AI 가 compare · explain · impact_check 결과로 채운 JSON(parseReport 가 모양을 검사한다). 서버가 모든 글을 이스케이프하고 접속 정보를 지운다.
// 안전: 비밀번호 · 접속 주소 · 호스트 · 계정은 넣지 않고(scrub), 바인드 값 중 문자열은 길이만(maskBind), 데이터 행은 받지 않는다(compare 의 행 수 · 체크섬 · 시간만).
// 시안: scratchpad sql-tuning-report.html — CSS 와 마크업을 그대로 옮기고, 코드 비교(diff)는 시안처럼 AI 가 HTML 을 짜지 않고 두 SQL 에서 서버가 만든다.

import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { redact } from './guard.ts'

/** 글 하나(SQL · 실행계획)의 상한 — 넘으면 잘라 표시하고 알린다 */
export const MAX_TEXT = 200 * 1024
const MAX_SHORT = 2000
/** 결과서 폴더 — 표준 29번: 프로젝트 안 파일은 .litecode/plugins/<id>/ 아래에만(플러그인을 지우면 앱이 통째로 지운다) */
export const REPORT_DIR = '.litecode/plugins/sql-tuning/reports'
/** 0.17 까지 결과서를 쓰던 자리 — 다음 결과서를 쓸 때 REPORT_DIR 로 옮긴다 */
export const OLD_REPORT_DIR = 'sql-tuning-reports'

/** ok = 고친 SQL 을 쓴다 · hold = 고친 SQL 이 틀렸다(결과가 다름 · 나빠진 조합) · keep = 원래 SQL 을 그대로 둔다(바꿀 만큼 나아지지 않음) */
export type Verdict = 'ok' | 'hold' | 'keep'
export type Level = 'low' | 'medium' | 'high' | 'unknown'
export type RuleStatus = 'applied' | 'already' | 'failed' | 'not_fixed'
export interface PlanSide { op: string; detail?: string }
/** buffers — compare 가 찍은 논리 읽기(블록). Oracle 판단의 첫 기준 */
export interface RunSide { rows: number; checksum: string; ms: number; buffers?: number; disk?: number; pgaKb?: number; tempKb?: number }
export type ComboResult = 'better' | 'same' | 'worse'
/** 동적 쿼리 조건 조합 하나의 전후 결과 — compare 세트와 별개로 조합마다 한 줄 */
export interface Combination { label: string; result: ComboResult; note?: string }
export interface CompareSet { label: string; binds?: unknown; original: RunSide; candidate: RunSide; partial?: boolean }
/** 시도한 것 한 줄 — ① 고쳐 쓰기 ② 힌트 ③ 인덱스 ④ 구조(분리 · 합치기 · 정규화). 결과는 칩 하나 + 한 줄 */
export const TRY_STEPS = ['rewrite', 'hint', 'index', 'structure'] as const
export const TRY_RESULTS = ['not_applicable', 'no_effect', 'exists', 'proposed', 'improved', 'check'] as const
export type TryStep = (typeof TRY_STEPS)[number]
export type TryResult = (typeof TRY_RESULTS)[number]
export interface Tried { step: TryStep; result: TryResult; note: string }

/** 요약 칸 한 줄의 상한(글자) — 넘으면 자르지 않고 되돌린다. AI 가 문단 덩어리를 쓰지 못하게 */
export const LINE_MAX = 80

export interface ReportInput {
  verdict: Verdict
  target: string
  kind?: string
  project?: string
  db: 'oracle'
  /** 연결 이름(계정계 · 정보계 …) — 연결이 여럿일 때. 주소 · 계정은 적지 않는다 */
  connection?: string
  schema?: string
  source?: { file: string; line?: number }
  original_sql: string
  candidate_sql: string
  diff_note?: string
  /** 결론 한 문장 — 결과서 맨 위 */
  conclusion: string
  /** 원인 — 한 줄에 한 가지, 3개까지. hold · keep 이면 필수 */
  causes?: string[]
  /** 시도한 것 — 단계마다 한 줄. structure(분리 · 구조 검토)는 늘 있다 */
  tried: Tried[]
  /** 다음에 할 일 — 3개까지 */
  next?: string[]
  cost?: { before: number; after: number }
  plan?: { what: string; before: PlanSide; after: PlanSide; changed?: boolean }[]
  plan_full?: { before: string; after: string }
  compare: CompareSet[]
  combinations?: Combination[]
  /** for — 어느 SQL 을 위한 인덱스인가. hold 면 꼭 적고, 'original' 만 남는다 */
  index?: { ddl: string; for?: 'original' | 'rewrite'; write_load: { level: Level; note: string }; other_queries: { level: Level; note: string }; effect_verified: boolean; effect_note?: string }
  standard?: { file: string; rules_total?: number }
  rules?: { id: string; text: string; status: RuleStatus; where?: string }[]
  limits?: string[]
  unknown?: string[]
  estimates?: string[]
}

export type Parsed = { ok: true; input: ReportInput; notices: string[] } | { ok: false; error: string }

// ── 입력 검사 ─────────────────────────────────────────────────────────────────

/** 설명 글에 섞이면 안 되는 문자 — 사내 모델이 아랍 문자 · 한자 · 가나 등을 섞어 쓰는 일이 있다. SQL · 실행계획 · 파일 이름 칸은 보지 않는다 */
const FOREIGN = /[\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]+/
const CODE_KEYS = new Set(['original_sql', 'candidate_sql', 'before', 'after', 'ddl', 'checksum', 'code', 'file', 'op', 'detail'])

const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

class Check {
  errors: string[] = []
  notices: string[] = []
  str(o: Record<string, unknown>, key: string, at: string, required: boolean, max = MAX_SHORT): string | undefined {
    const value = o[key]
    if (value === undefined || value === null || value === '') {
      if (required) this.errors.push(`${at}${key} is required`)
      return undefined
    }
    if (typeof value !== 'string') {
      this.errors.push(`${at}${key} must be a string`)
      return undefined
    }
    const foreign = CODE_KEYS.has(key) ? null : FOREIGN.exec(value)
    if (foreign) {
      this.errors.push(`${at}${key} contains characters that are neither Korean nor English ("${foreign[0]}") — rewrite it in Korean`)
      return undefined
    }
    if (value.length > max) {
      this.notices.push(`${at}${key} was cut to ${max} characters (it had ${value.length}).`)
      return value.slice(0, max)
    }
    return value
  }
  num(o: Record<string, unknown>, key: string, at: string, required: boolean): number | undefined {
    const value = o[key]
    if (value === undefined || value === null) {
      if (required) this.errors.push(`${at}${key} is required`)
      return undefined
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      this.errors.push(`${at}${key} must be a number >= 0`)
      return undefined
    }
    return value
  }
  obj(o: Record<string, unknown>, key: string, at: string, required: boolean): Record<string, unknown> | undefined {
    const value = o[key]
    if (value === undefined || value === null) {
      if (required) this.errors.push(`${at}${key} is required`)
      return undefined
    }
    if (!isObj(value)) {
      this.errors.push(`${at}${key} must be an object`)
      return undefined
    }
    return value
  }
  list(o: Record<string, unknown>, key: string, at: string, required: boolean, max: number): unknown[] | undefined {
    const value = o[key]
    if (value === undefined || value === null) {
      if (required) this.errors.push(`${at}${key} is required`)
      return undefined
    }
    if (!Array.isArray(value) || (required && value.length === 0)) {
      this.errors.push(`${at}${key} must be ${required ? 'a non-empty ' : 'an '}array`)
      return undefined
    }
    if (value.length > max) {
      this.notices.push(`${at}${key} was cut to ${max} items (it had ${value.length}).`)
      return value.slice(0, max)
    }
    return value
  }
  strings(o: Record<string, unknown>, key: string): string[] | undefined {
    const items = this.list(o, key, '', false, 20)
    if (!items) return undefined
    if (items.some((item) => typeof item !== 'string')) {
      this.errors.push(`${key} must be an array of strings`)
      return undefined
    }
    return (items as string[]).map((item) => item.slice(0, MAX_SHORT))
  }
  /** 요약 칸 한 줄 — 줄바꿈 · 마크다운 없이 LINE_MAX 자 안. 넘으면 자르지 않고 틀렸다고 알린다(백틱 \`이름\` 은 코드 모양으로 쓴다) */
  line(value: unknown, at: string): string | undefined {
    if (typeof value !== 'string' || !value.trim()) {
      this.errors.push(`${at} must be a non-empty string`)
      return undefined
    }
    const text = value.trim()
    const problems: string[] = []
    if ([...text].length > LINE_MAX) problems.push(`${[...text].length} characters (at most ${LINE_MAX})`)
    if (/[\r\n]/.test(text)) problems.push('a line break')
    if (/\*\*|__|^#{1,6}\s|^[-*+]\s|^\d+[.)]\s|\[[^\]]*\]\([^)]*\)/.test(text)) problems.push('markdown (**bold**, headings, list marks or links)')
    const foreign = FOREIGN.exec(text)
    if (foreign) problems.push(`characters that are neither Korean nor English ("${foreign[0]}")`)
    if (problems.length) {
      this.errors.push(`${at} has ${problems.join(' and ')} — write one short plain sentence: one thing per line, plain Korean words instead of jargon, each number once, backticks only around names`)
      return undefined
    }
    return text
  }
  lines(o: Record<string, unknown>, key: string, required: boolean, max: number): string[] | undefined {
    const value = o[key]
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0 && !required)) {
      if (required) this.errors.push(`${key} is required (1-${max} short lines)`)
      return undefined
    }
    if (!Array.isArray(value) || value.length === 0) {
      this.errors.push(`${key} must be ${required ? 'a non-empty' : 'an'} array of short lines`)
      return undefined
    }
    if (value.length > max) {
      this.errors.push(`${key} has ${value.length} lines (at most ${max}) — keep only the most important`)
      return undefined
    }
    const out = value.map((item, at) => this.line(item, `${key}[${at}]`))
    return out.every((item): item is string => item !== undefined) ? out : undefined
  }
  oneOf<T extends string>(o: Record<string, unknown>, key: string, at: string, allowed: readonly T[], required: boolean): T | undefined {
    const value = o[key]
    if (value === undefined || value === null) {
      if (required) this.errors.push(`${at}${key} is required (${allowed.join(' | ')})`)
      return undefined
    }
    if (typeof value !== 'string' || !allowed.includes(value as T)) {
      this.errors.push(`${at}${key} must be one of ${allowed.join(' | ')}`)
      return undefined
    }
    return value as T
  }
}

/** 결과서에 넣을 compare 세트 수 — 조건 조합 여러 개 × 바인드 여러 개를 담는다 */
const MAX_COMPARE_ITEMS = 20
const LEVELS = ['low', 'medium', 'high', 'unknown'] as const
const COMBO_RESULT = ['better', 'same', 'worse'] as const
const RULE_STATUS = ['applied', 'already', 'failed', 'not_fixed'] as const
const same = (set: CompareSet): boolean => set.original.rows === set.candidate.rows && set.original.checksum === set.candidate.checksum

function runSide(c: Check, o: Record<string, unknown>, key: string, at: string): RunSide | undefined {
  const side = c.obj(o, key, at, true)
  if (!side) return undefined
  const rows = c.num(side, 'rows', `${at}${key}.`, true)
  const ms = c.num(side, 'ms', `${at}${key}.`, true)
  const checksum = c.str(side, 'checksum', `${at}${key}.`, true, 100)
  const buffers = c.num(side, 'buffers', `${at}${key}.`, false)
  const disk = c.num(side, 'disk', `${at}${key}.`, false)
  const pgaKb = c.num(side, 'pga_kb', `${at}${key}.`, false)
  const tempKb = c.num(side, 'temp_kb', `${at}${key}.`, false)
  return rows === undefined || ms === undefined || checksum === undefined ? undefined : { rows, ms, checksum, ...(buffers !== undefined && { buffers }), ...(disk !== undefined && { disk }), ...(pgaKb !== undefined && { pgaKb }), ...(tempKb !== undefined && { tempKb }) }
}

function planSide(c: Check, o: Record<string, unknown>, key: string, at: string): PlanSide | undefined {
  const side = c.obj(o, key, at, true)
  if (!side) return undefined
  const op = c.str(side, 'op', `${at}${key}.`, true, 300)
  const detail = c.str(side, 'detail', `${at}${key}.`, false, 300)
  return op === undefined ? undefined : { op, ...(detail && { detail }) }
}

/** 도구 인자 → 결과서 입력. 빠진 · 틀린 칸은 한꺼번에 알려 준다 */
export function parseReport(args: Record<string, unknown>): Parsed {
  const c = new Check()
  const verdict = c.oneOf(args, 'verdict', '', ['ok', 'hold', 'keep'], true)
  const target = c.str(args, 'target', '', true, 300)
  const db = c.oneOf(args, 'db', '', ['oracle'], true)
  const original = c.str(args, 'original_sql', '', true, MAX_TEXT)
  const candidate = c.str(args, 'candidate_sql', '', true, MAX_TEXT)
  const sets: CompareSet[] = []
  ;(c.list(args, 'compare', '', true, MAX_COMPARE_ITEMS) ?? []).forEach((item, at) => {
    const where = `compare[${at}].`
    if (!isObj(item)) return void c.errors.push(`compare[${at}] must be an object`)
    const label = c.str(item, 'label', where, true, 300)
    const o = runSide(c, item, 'original', where)
    const n = runSide(c, item, 'candidate', where)
    if (label !== undefined && o && n) sets.push({ label, binds: item['binds'], original: o, candidate: n, ...(item['partial'] === true && { partial: true }) })
  })

  const combinations: Combination[] = []
  c.list(args, 'combinations', '', false, 12)?.forEach((item, at) => {
    const where = `combinations[${at}].`
    if (!isObj(item)) return void c.errors.push(`combinations[${at}] must be an object`)
    const label = c.str(item, 'label', where, true, 300)
    const result = c.oneOf(item, 'result', where, COMBO_RESULT, true)
    const note = c.str(item, 'note', where, false, 500)
    if (label !== undefined && result) combinations.push({ label, result, ...(note && { note }) })
  })

  const conclusion = c.line(args['conclusion'], 'conclusion')
  const causes = c.lines(args, 'causes', verdict === 'hold' || verdict === 'keep', 3)
  const next = c.lines(args, 'next', false, 3)
  const tried: Tried[] = []
  ;(c.list(args, 'tried', '', true, TRY_STEPS.length) ?? []).forEach((item, at) => {
    const where = `tried[${at}].`
    if (!isObj(item)) return void c.errors.push(`tried[${at}] must be an object`)
    const step = c.oneOf(item, 'step', where, TRY_STEPS, true)
    const result = c.oneOf(item, 'result', where, TRY_RESULTS, true)
    const note = c.line(item['note'], `${where}note`)
    if (step && tried.some((done) => done.step === step)) return void c.errors.push(`tried has ${step} twice — one line per step`)
    if (step && result && note) tried.push({ step, result, note })
  })
  // 분리 · 구조 검토는 답마다 한다(SKILL) — 결과서에도 늘 한 줄
  if (Array.isArray(args['tried']) && !(args['tried'] as unknown[]).some((item) => isObj(item) && item['step'] === 'structure')) c.errors.push("tried must include the structure step (the split and structure check: 'proposed' with the proposal, or 'not_applicable' with the reason)")

  const input: Partial<ReportInput> = {}
  for (const key of ['kind', 'project', 'connection', 'schema', 'diff_note'] as const) {
    const value = c.str(args, key, '', false, key === 'diff_note' ? 1000 : key === 'connection' ? 60 : 300)
    if (value) input[key] = value
  }
  const source = c.obj(args, 'source', '', false)
  if (source) {
    const file = c.str(source, 'file', 'source.', true, 500)
    const line = c.num(source, 'line', 'source.', false)
    if (file) input.source = { file, ...(line !== undefined && { line: Math.trunc(line) }) }
  }
  const cost = c.obj(args, 'cost', '', false)
  if (cost) {
    const before = c.num(cost, 'before', 'cost.', true)
    const after = c.num(cost, 'after', 'cost.', true)
    if (before !== undefined && after !== undefined) input.cost = { before, after }
  }
  const plan = c.list(args, 'plan', '', false, 30)
  if (plan) {
    input.plan = []
    plan.forEach((item, at) => {
      const where = `plan[${at}].`
      if (!isObj(item)) return void c.errors.push(`plan[${at}] must be an object`)
      const what = c.str(item, 'what', where, true, 200)
      const before = planSide(c, item, 'before', where)
      const after = planSide(c, item, 'after', where)
      if (what !== undefined && before && after) input.plan!.push({ what, before, after, ...(typeof item['changed'] === 'boolean' && { changed: item['changed'] }) })
    })
  }
  const full = c.obj(args, 'plan_full', '', false)
  if (full) {
    const before = c.str(full, 'before', 'plan_full.', true, MAX_TEXT)
    const after = c.str(full, 'after', 'plan_full.', true, MAX_TEXT)
    if (before !== undefined && after !== undefined) input.plan_full = { before, after }
  }
  const index = c.obj(args, 'index', '', false)
  if (index) {
    const ddl = c.str(index, 'ddl', 'index.', true, 2000)
    const load = c.obj(index, 'write_load', 'index.', true)
    const other = c.obj(index, 'other_queries', 'index.', true)
    const loadLevel = load && c.oneOf(load, 'level', 'index.write_load.', LEVELS, true)
    const loadNote = load && c.str(load, 'note', 'index.write_load.', true, 1000)
    const otherLevel = other && c.oneOf(other, 'level', 'index.other_queries.', LEVELS, true)
    const otherNote = other && c.str(other, 'note', 'index.other_queries.', true, 1000)
    if (typeof index['effect_verified'] !== 'boolean') c.errors.push('index.effect_verified is required (true only when you measured the effect)')
    const effectNote = c.str(index, 'effect_note', 'index.', false, 1000)
    const forWhat = c.oneOf(index, 'for', 'index.', ['original', 'rewrite'], false)
    if (ddl && loadLevel && loadNote && otherLevel && otherNote && typeof index['effect_verified'] === 'boolean') {
      input.index = { ddl, write_load: { level: loadLevel, note: loadNote }, other_queries: { level: otherLevel, note: otherNote }, effect_verified: index['effect_verified'], ...(forWhat && { for: forWhat }), ...(effectNote && { effect_note: effectNote }) }
    }
  }
  const standard = c.obj(args, 'standard', '', false)
  if (standard) {
    const file = c.str(standard, 'file', 'standard.', true, 300)
    const total = c.num(standard, 'rules_total', 'standard.', false)
    if (file) input.standard = { file, ...(total !== undefined && { rules_total: Math.trunc(total) }) }
  }
  const rules = c.list(args, 'rules', '', false, 50)
  if (rules) {
    input.rules = []
    rules.forEach((item, at) => {
      const where = `rules[${at}].`
      if (!isObj(item)) return void c.errors.push(`rules[${at}] must be an object`)
      const id = c.str(item, 'id', where, true, 40)
      const text = c.str(item, 'text', where, true, 300)
      const status = c.oneOf(item, 'status', where, RULE_STATUS, true)
      const at2 = c.str(item, 'where', where, false, 300)
      if (id && text && status) input.rules!.push({ id, text, status, ...(at2 && { where: at2 }) })
    })
  }
  for (const key of ['limits', 'unknown', 'estimates'] as const) {
    const value = c.strings(args, key)
    if (value) input[key] = value
  }

  if (verdict === 'ok' && sets.some((set) => !same(set))) c.errors.push("verdict is 'ok' but a compare set returned different rows or checksum — use 'hold' and say why in causes")
  if (verdict === 'ok' && combinations.some((item) => item.result === 'worse')) c.errors.push("verdict is 'ok' but a condition combination got worse — use 'hold', or change the fix and run it again")
  if (verdict === 'ok' && sets.length > 0 && sets.every(same)) {
    const { gain, costs } = judgeGain(compareMetrics(sets))
    if (!gain) c.errors.push(`verdict is 'ok' but the candidate is not clearly faster (time or buffers must drop by ${GAIN.ratio * 100}% or more, beyond ${GAIN.ms} ms / ${GAIN.buffers} buffers) — use 'keep' and say why in causes: keeping the original SQL is a valid answer`)
    if (costs.length) c.errors.push(`verdict is 'ok' but the candidate pays for it with ${costs.join(', ')} — use 'keep' and say why in causes, or find a fix without that cost`)
  }
  if (verdict === 'keep' && sets.some((set) => !same(set))) c.errors.push("verdict is 'keep' but a compare set returned different rows or checksum — use 'hold' (the candidate is wrong) and say why in causes")
  if (verdict === 'hold' && input.index && !input.index.for) c.errors.push("index.for is required when verdict is 'hold' — 'original' if the index is for the original SQL (it is kept), 'rewrite' if it is for the held candidate (it is left out)")
  if (c.errors.length) return { ok: false, error: `report input is not valid:\n- ${c.errors.join('\n- ')}\nFill the fields from the tool results (compare, explain, impact_check); do not guess.` }

  if (verdict === 'hold' && input.index?.for === 'rewrite') {
    delete input.index
    c.notices.push('index was left out because the verdict is hold — no index proposal is made for an unconfirmed rewrite.')
  }
  if (verdict === 'ok' && input.index && !input.index.effect_verified) {
    delete input.index
    c.notices.push('index was left out — the rewrite already clears the success bar and the index effect was not measured. Stop at the rewrite; propose an index in a separate run only if it is still needed.')
  }
  return { ok: true, input: { verdict: verdict!, target: target!, db: db!, original_sql: original!, candidate_sql: candidate!, compare: sets, ...(combinations.length > 0 && { combinations }), conclusion: conclusion!, tried, ...(causes && { causes }), ...(next && { next }), ...input }, notices: c.notices }
}

// ── 지우기 · 이스케이프 ───────────────────────────────────────────────────────

/** 이스케이프한 AI 글의 `코드` · **굵게** → 태그. 코드 안의 ** 는 그대로 둔다 */
export function inlineMarks(escaped: string): string {
  return escaped
    .split(/(`[^`]+`)/g)
    .map((part) => (/^`[^`]+`$/.test(part) ? `<code>${part.slice(1, -1)}</code>` : part.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>')))
    .join('')
}
export const esc = (text: string): string => text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const HIDDEN = '‹숨김›'

/** 접속 주소에서 결과서에 넣으면 안 되는 값 — 비밀번호 · 호스트 · 계정. 계정이 스키마와 같으면(Oracle 은 흔하다) 객체 소유자 이름이라 지우지 않는다 */
export function hiddenValues(databaseUrl: string, schema?: string): string[] {
  try {
    const url = new URL(databaseUrl)
    const user = decodeURIComponent(url.username)
    const values = [decodeURIComponent(url.password), url.hostname.replace(/^\[|\]$/g, ''), user.toLowerCase() === schema?.toLowerCase() ? '' : user]
    return values.filter((value) => value.length >= 3)
  } catch {
    return []
  }
}

/** 글에서 접속 주소(비밀번호 포함) · 숨길 값을 지운다 */
export function scrub(text: string, hide: string[]): string {
  let out = redact(text).replace(/\b(?:oracle|postgres(?:ql)?):\/\/[^\s'"<>]+/gi, HIDDEN).replace(/\bjdbc:[^\s'"<>]+/gi, HIDDEN)
  for (const value of hide) out = out.replace(new RegExp(`(?<![\\w.-])${escapeRegExp(value)}(?![\\w-])`, 'gi'), HIDDEN)
  return out
}

/** 바인드 값 — 숫자 · 불리언 · NULL 은 그대로, 문자열은 길이만(이메일 · 이름 같은 개인정보 방지) */
export function maskBind(value: unknown): string {
  if (typeof value === 'string') return `‹문자열 ${[...value].length}자›`
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null || value === undefined) return 'NULL'
  return '‹값›'
}

/** 바인드 묶음의 이름(compare 도구가 `{"d":"2026-10-15"}` 처럼 실제 값을 넣어 준다)에서 문자열 바인드 값을 가린다 —
 *  따옴표로 감싼 값은 늘, 따옴표 없는 값은 3자 이상일 때만(짧은 값이 다른 글자를 망가뜨리지 않게) */
export function maskLabel(label: string, binds: unknown): string {
  const values = Array.isArray(binds) ? binds : isObj(binds) ? Object.values(binds) : []
  const strings = values.filter((value): value is string => typeof value === 'string' && value.length > 0).sort((a, b) => b.length - a.length)
  let out = label
  for (const value of strings) {
    const mask = maskBind(value)
    out = out.split(`"${value}"`).join(`"${mask}"`)
    if ([...value].length >= 3) out = out.split(value).join(mask)
  }
  return out
}

export function maskBinds(binds: unknown): string {
  if (Array.isArray(binds)) return binds.map((value, at) => `#${at + 1}=${maskBind(value)}`).join(' ')
  if (isObj(binds)) return Object.entries(binds).map(([name, value]) => `${name}=${maskBind(value)}`).join(' ')
  return '(바인드 없음)'
}

// ── 코드 비교(diff) ───────────────────────────────────────────────────────────

export type DiffRow = { kind: 'same' | 'chg' | 'add' | 'del'; ln: number; left: string; rn: number; right: string }

/** 가장 긴 공통 부분열로 맞춘 인덱스 쌍 — 크기가 크면 공통 없음으로 본다(전부 바뀜) */
function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): [number, number][] {
  if (a.length * b.length > 4_000_000) return []
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i]![j] = eq(a[i]!, b[j]!) ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
  const pairs: [number, number][] = []
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (eq(a[i]!, b[j]!)) pairs.push([i++, j++])
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) i++
    else j++
  }
  return pairs
}

export function diffLines(original: string, candidate: string): DiffRow[] {
  const a = original.replace(/\s+$/, '').split(/\r?\n/)
  const b = candidate.replace(/\s+$/, '').split(/\r?\n/)
  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  const flush = (toI: number, toJ: number): void => {
    // 사이에 낀 줄 — 앞에서부터 짝지어 바뀐 줄, 남는 것은 지움 · 더함
    const dels = a.slice(i, toI)
    const adds = b.slice(j, toJ)
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      const hasL = k < dels.length
      const hasR = k < adds.length
      rows.push({ kind: hasL && hasR ? 'chg' : hasL ? 'del' : 'add', ln: hasL ? i + k + 1 : 0, left: dels[k] ?? '', rn: hasR ? j + k + 1 : 0, right: adds[k] ?? '' })
    }
    i = toI
    j = toJ
  }
  for (const [x, y] of [...lcs(a, b, (p, q) => p.trim() === q.trim()), [a.length, b.length] as [number, number]]) {
    flush(x, y)
    if (x < a.length) rows.push({ kind: 'same', ln: x + 1, left: a[x]!, rn: y + 1, right: b[y]! })
    i = x + 1
    j = y + 1
  }
  return rows
}

const tokens = (line: string): string[] => line.match(/\w+|\s+|[^\w\s]/gu) ?? []

/** 한 줄 안에서 달라진 낱말만 <mark> 로 — 입력은 이스케이프 전 글 */
function markWords(left: string, right: string): [string, string] {
  const a = tokens(left)
  const b = tokens(right)
  const pairs = lcs(a, b, (x, y) => x === y)
  const keepA = new Set(pairs.map(([x]) => x))
  const keepB = new Set(pairs.map(([, y]) => y))
  const build = (list: string[], keep: Set<number>, cls: string): string => {
    let out = ''
    let open = false
    list.forEach((token, at) => {
      const marked = !keep.has(at) && !/^\s+$/.test(token)
      if (marked && !open) out += `<mark class="${cls}">`
      if (!marked && open) out += '</mark>'
      open = marked
      out += esc(token)
    })
    return open ? `${out}</mark>` : out
  }
  return [build(a, keepA, 'd'), build(b, keepB, 'a')]
}

// ── 결과서 ────────────────────────────────────────────────────────────────────

const STYLE = `
:root{--paper:#eef0f4;--sheet:#ffffff;--well:#f5f6f9;--rule:rgba(20,28,46,.10);--rule-strong:rgba(20,28,46,.18);--ink:#141a29;--ink-2:#566077;--ink-3:#8a93a6;--probe:#2d4fd6;--probe-wash:#eef1fd;--pass:#167a3f;--pass-wash:#e4f5ea;--bad:#c0332b;--bad-wash:#fdecea;--warn:#8a5200;--warn-wash:#fff6e8;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--paper:#0e1118;--sheet:#161b26;--well:#1b2130;--rule:rgba(255,255,255,.08);--rule-strong:rgba(255,255,255,.16);--ink:#e9ecf4;--ink-2:#a2abc0;--ink-3:#6e788f;--probe:#8fa4ff;--probe-wash:#1f2745;--pass:#63d28f;--pass-wash:#15301f;--bad:#f2928b;--bad-wash:#3a1e1c;--warn:#f0a53a;--warn-wash:rgba(240,165,58,.14);color-scheme:dark}}
*{box-sizing:border-box}
html{-webkit-font-smoothing:antialiased}
body{margin:0;background:var(--paper);color:var(--ink);font:13px/1.55 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;font-variant-numeric:tabular-nums;word-break:keep-all}
h1,h2,h3,p,dl,dd,ul{margin:0}
h1,h2,h3{text-wrap:balance}
p{text-wrap:pretty}
code,pre,.mono{font-family:var(--mono)}
summary:focus-visible{outline:2px solid var(--probe);outline-offset:2px}
article{max-width:920px;margin:12px auto 40px;background:var(--sheet);border-radius:12px;box-shadow:0 0 0 1px var(--rule);padding:36px 40px 28px}
.sec{padding:26px 0 0;margin-top:26px;border-top:1px solid var(--rule)}
.sec>.h{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap}
.sec h2{font-size:14.5px;font-weight:650;line-height:1.3;display:flex;align-items:baseline;gap:10px}
.sec h2 .no{font:600 11.5px var(--mono);color:var(--ink-3);letter-spacing:.02em}
.sec .meta{font-size:12px;color:var(--ink-3)}
.lbl{font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3)}
.chip{display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:99px;font-size:12px;font-weight:700;white-space:nowrap}
.chip.ok{background:var(--pass-wash);color:var(--pass)}
.chip.bad{background:var(--bad-wash);color:var(--bad)}
.chip.warn{background:var(--warn-wash);color:var(--warn)}
.chip.off{background:var(--well);color:var(--ink-2);font-weight:600;box-shadow:inset 0 0 0 1px var(--rule)}
.head{padding-bottom:18px;border-bottom:2px solid var(--ink)}
.head .eyebrow{display:flex;align-items:center;justify-content:space-between;gap:10px}
.head h1{margin-top:6px;font-size:21px;line-height:1.3;font-weight:700;letter-spacing:-.018em;overflow-wrap:anywhere}
.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px 20px;margin-top:16px}
.facts div{display:grid;gap:2px;align-content:start;min-width:0}
.facts dt{font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3)}
.facts dd{font-size:13px;overflow-wrap:anywhere}
.facts dd small{display:block;color:var(--ink-3);font-size:12px}
.facts .src{grid-column:1/-1}
.facts code{font-size:12px}
.sum{margin-top:22px;padding:18px 20px 16px;border-radius:12px;background:var(--well);box-shadow:inset 0 0 0 1px var(--rule);display:grid;gap:14px}
.ruling{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.ruling .chip{position:relative;top:-2px}
.concl{flex:1 1 320px;font-size:18px;line-height:1.4;font-weight:650;letter-spacing:-.012em;text-wrap:balance;overflow-wrap:anywhere}
.nums{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));border-top:1px solid var(--rule);padding-top:12px;margin:0}
.nums div{display:grid;gap:1px;align-content:start;padding:0 16px;min-width:0}
.nums div:first-child{padding-left:0}
.nums div+div{box-shadow:inset 1px 0 0 var(--rule)}
.nums dt{font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3)}
.nums dd{margin:0;font-size:17px;font-weight:700;letter-spacing:-.015em}
.nums dd.bad{color:var(--bad)}
.nums dd small{font-size:12px;font-weight:600;color:var(--ink-2)}
.nums .was{color:var(--ink-3);font-weight:600}
.nums .arrow{color:var(--ink-3);font-weight:500}
.nums .up{color:var(--warn)}
.nums .sub{font-size:12px;color:var(--ink-3)}
.nums .sub.ok{color:var(--pass);font-weight:600}
.nums .sub.warn{color:var(--warn);font-weight:600}
.nums .sub.bad{color:var(--bad);font-weight:600}
.blk{margin-top:22px}
.bh{font-size:14.5px;font-weight:650;margin-bottom:8px}
.pts{list-style:none;padding:0;margin:0;display:grid;gap:6px}
.pts li{position:relative;padding-left:16px;font-size:13.5px;line-height:1.55;text-wrap:pretty;overflow-wrap:anywhere}
.pts li::before{content:"";position:absolute;left:3px;top:.62em;width:5px;height:5px;border-radius:50%;background:var(--ink-3)}
.pts.todo li::before{content:"→";background:none;width:auto;height:auto;top:0;left:0;color:var(--probe);font-weight:700}
.pts code,.tries code,.concl code{font-size:.92em;padding:0 4px;border-radius:4px;background:var(--well);box-shadow:inset 0 0 0 1px var(--rule)}
.tries{list-style:none;padding:0;margin:0;display:grid;border-radius:8px;box-shadow:0 0 0 1px var(--rule);overflow:hidden}
.tries li{display:grid;grid-template-columns:22px auto auto minmax(0,1fr);align-items:baseline;gap:4px 10px;padding:9px 12px;border-top:1px solid var(--rule);font-size:13px}
.tries li:first-child{border-top:0}
.tries .n{color:var(--ink-3);font-weight:600}
.tries b{font-weight:650;white-space:nowrap}
.tries .chip{height:20px;font-size:11.5px;justify-self:start}
.tries .why{color:var(--ink-2);text-wrap:pretty;overflow-wrap:anywhere}
.chip.tint{background:var(--probe-wash);color:var(--probe)}
.detail-hd{margin-top:34px;padding-top:12px;border-top:2px solid var(--ink);display:flex;align-items:baseline;gap:10px}
.detail-hd span{font-size:14.5px;font-weight:700}
.detail-hd small{font-size:12px;color:var(--ink-3)}
.detail-hd+.sec{border-top:0;margin-top:6px;padding-top:12px}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 10px;font-size:11.5px;font-weight:600;color:var(--ink-3);margin-bottom:6px;align-items:center}
.cols span{display:flex;align-items:center;gap:8px;letter-spacing:.06em}
.diff{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;font:12px/1.6 var(--mono);border-radius:8px;overflow:hidden;box-shadow:0 0 0 1px var(--rule)}
.diff td{padding:0 8px;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--sheet);word-break:normal}
.diff td.n{width:30px;padding:0 6px 0 0;text-align:right;color:var(--ink-3);font-size:11px;user-select:none;background:var(--well);word-break:normal}
.diff td.g{width:10px;padding:0;background:var(--paper)}
.diff td.empty{background:var(--well)}
.diff tr.chg td.l{background:var(--bad-wash)}
.diff tr.chg td.r{background:var(--pass-wash)}
.diff tr.add td.r{background:var(--pass-wash)}
.diff tr.del td.l{background:var(--bad-wash)}
.diff mark{border-radius:3px;padding:0 1px;color:inherit;font-weight:700}
.diff mark.d{background:color-mix(in srgb,var(--bad) 26%,transparent)}
.diff mark.a{background:color-mix(in srgb,var(--pass) 26%,transparent)}
.diff td.mk{width:16px;padding:0 0 0 6px;font-weight:700;user-select:none;color:var(--ink-3)}
.diff tr.chg td.l.mk,.diff tr.del td.l.mk{color:var(--bad)}
.diff tr.chg td.r.mk,.diff tr.add td.r.mk{color:var(--pass)}
.note{margin-top:10px;font-size:12.5px;color:var(--ink-2)}
.note b{color:var(--ink);font-weight:650}
.pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 10px}
.plan{border-radius:8px;box-shadow:0 0 0 1px var(--rule);overflow:hidden}
.plan .row{display:grid;grid-template-columns:minmax(76px,.5fr) minmax(0,1fr) minmax(0,1fr);gap:0 10px;border-top:1px solid var(--rule)}
.plan .row:first-child{border-top:0}
.plan .row.hd{background:var(--well);font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3)}
.plan .row>*{padding:9px 12px;min-width:0}
.plan .what{font-size:12.5px;color:var(--ink-2);padding-right:0}
.plan .op{display:grid;gap:2px;align-content:start}
.plan .op code{font-size:12px;overflow-wrap:anywhere;color:var(--ink)}
.plan .op small{font-size:12px;color:var(--ink-3)}
.plan .row.hot .op.b{background:var(--bad-wash)}
.plan .row.hot .op.a{background:var(--pass-wash)}
.plan .op.b.same,.plan .op.a.same{color:var(--ink-2)}
.plan.flat .row.hot .op.b,.plan.flat .row.hot .op.a{background:var(--well)}
.plan.flat.worse .row.hot .op.a{background:var(--warn-wash)}
details.full{margin-top:10px}
details.full summary{display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:0 4px;color:var(--probe);font-size:12.5px;font-weight:500;cursor:pointer;border-radius:6px;list-style:none}
details.full summary::-webkit-details-marker{display:none}
details.full summary::before{content:"";width:6px;height:6px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(-45deg);margin-right:4px}
details.full[open] summary::before{transform:rotate(45deg)}
details.full .pair{margin-top:8px;grid-template-columns:minmax(0,1fr);gap:10px}
pre.raw{margin:0;padding:10px 12px;border-radius:8px;background:var(--well);box-shadow:inset 0 0 0 1px var(--rule);font:11.5px/1.6 var(--mono);color:var(--ink-2);overflow-x:auto;white-space:pre}
.pairlbl{font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3);margin-bottom:4px}
.cmp{width:100%;border-collapse:separate;border-spacing:0;border-radius:8px;overflow:hidden;box-shadow:0 0 0 1px var(--rule);font-size:12.5px}
.cmp th,.cmp td{padding:8px 10px;text-align:right;vertical-align:middle;border-top:1px solid var(--rule)}
.cmp thead th{border-top:0;background:var(--well);font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3);white-space:nowrap}
.cmp thead tr.g th{text-align:center;color:var(--ink-2);border-left:1px solid var(--rule)}
.cmp thead tr.g th:first-child{border-left:0}
.cmp thead tr.s th{border-top:1px solid var(--rule)}
.cmp .set{text-align:left;width:26%}
.cmp .set b{display:block;font-weight:650}
.cmp .set span{display:block;font:11.5px/1.45 var(--mono);color:var(--ink-3);overflow-wrap:anywhere}
.cmp .sum{font:12px var(--mono);color:var(--ink-2)}
.cmp .sum.diffsum{color:var(--bad);font-weight:700}
.cmp td.after{font-weight:650}
.cmp td.sep,.cmp th.sep{border-left:1px solid var(--rule)}
.cmp .v{text-align:center;white-space:nowrap}
.cmp tr.differ td{background:var(--bad-wash)}
.cmp td small{display:block;font-size:11.5px;color:var(--ink-3);font-weight:500}
.rowsdiff{color:var(--bad);font-weight:700}
.cmp-foot{margin-top:8px;font-size:12px;color:var(--ink-3);display:flex;gap:4px 16px;flex-wrap:wrap}
.ddl{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:10px 12px;border-radius:8px;background:var(--well);box-shadow:inset 0 0 0 1px var(--rule)}
.ddl code{flex:1 1 300px;min-width:0;font-size:12px;line-height:1.6;overflow-wrap:anywhere;white-space:pre-wrap}
.impact{margin-top:10px;display:grid;border-radius:8px;box-shadow:0 0 0 1px var(--rule);overflow:hidden}
.impact .r{display:grid;grid-template-columns:96px minmax(0,1fr);gap:4px 14px;padding:10px 12px;border-top:1px solid var(--rule)}
.impact .r:first-child{border-top:0}
.impact .k{display:grid;gap:4px;align-content:start;font-weight:650;font-size:12.5px;justify-items:start}
.impact .t{color:var(--ink-2);font-size:12.5px;overflow-wrap:anywhere}
.empty{padding:14px;border-radius:8px;background:var(--well);box-shadow:inset 0 0 0 1px var(--rule);display:grid;gap:2px}
.empty b{font-size:13.5px;font-weight:650}
.empty p{color:var(--ink-2);font-size:12.5px}
.rules{display:grid;border-radius:8px;box-shadow:0 0 0 1px var(--rule);overflow:hidden}
.rules .r{display:grid;grid-template-columns:62px minmax(0,1fr) auto;gap:4px 12px;align-items:baseline;padding:9px 12px;border-top:1px solid var(--rule);font-size:12.5px}
.rules .r:first-child{border-top:0}
.rules .r b{font:650 12px var(--mono);overflow-wrap:anywhere}
.rules .r span.tx{color:var(--ink-2)}
.rules .r em{font-style:normal;white-space:nowrap}
.rules .r .where{grid-column:2/4;font-size:12px;color:var(--ink-3);margin-top:-2px}
.src-line{margin-top:8px;font-size:12px;color:var(--ink-3)}
.two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px 28px}
.two h3{font-size:12.5px;font-weight:650;margin-bottom:6px}
.two ul{padding-left:16px;display:grid;gap:5px;color:var(--ink-2);font-size:12.5px;overflow-wrap:anywhere}
.two li::marker{color:var(--ink-3)}
.foot{margin-top:28px;padding-top:14px;border-top:1px solid var(--rule);display:flex;justify-content:space-between;gap:6px 20px;flex-wrap:wrap;font-size:12px;color:var(--ink-3)}
@media screen and (max-width:720px){
  article{padding:22px 16px 20px;border-radius:0;margin:8px 0 24px}
  .facts{grid-template-columns:repeat(2,minmax(0,1fr))}
  .sum{padding:14px}
  .concl{font-size:16.5px}
  .nums{grid-template-columns:1fr;gap:10px}
  .nums div{padding:0}
  .nums div+div{box-shadow:none;border-top:1px solid var(--rule);padding-top:10px}
  .tries li{grid-template-columns:22px auto minmax(0,1fr)}
  .tries .why{grid-column:2/-1}
  .cols{display:none}
  .diff,.diff tbody,.diff tr,.diff td{display:block}
  .diff tr{display:grid;grid-template-columns:30px minmax(0,1fr)}
  .diff td.g,.diff td.mk{display:none}
  .diff td.empty{display:none}
  .diff td.n:empty{display:none}
  .diff tr.same td.r,.diff tr.same td.rn{display:none}
  .diff tr.add td.r,.diff tr.del td.l{grid-column:2}
  .diff tr{box-shadow:0 1px 0 var(--rule)}
  .diff td.n{padding:0 6px 0 0}
  .pair{grid-template-columns:minmax(0,1fr);gap:10px}
  .plan .row{grid-template-columns:1fr}
  .plan .row.hd{display:none}
  .plan .what{padding-bottom:0;font-weight:650;color:var(--ink)}
  .plan .op::before{content:attr(data-side);font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3)}
  .cmp,.cmp tbody,.cmp tr,.cmp td{display:block}
  .cmp thead{display:none}
  .cmp tr{display:grid;grid-template-columns:1fr 1fr;gap:0}
  .cmp td{text-align:left;border-top:0;padding:4px 12px}
  .cmp tr{border-top:1px solid var(--rule);padding:6px 0}
  .cmp tr:first-child{border-top:0}
  .cmp td.set{grid-column:1/-1;width:auto;padding-top:6px}
  .cmp td.v{grid-column:1/-1;text-align:left;padding-bottom:6px}
  .cmp td[data-k]::before{content:attr(data-k);display:block;font-size:11.5px;font-weight:600;letter-spacing:.06em;color:var(--ink-3)}
  .cmp td.sep{border-left:0}
  .impact .r{grid-template-columns:1fr}
  .two{grid-template-columns:1fr}
  .rules .r{grid-template-columns:62px minmax(0,1fr)}
  .rules .r em{grid-column:2}
  .rules .r .where{grid-column:2}
}
/* 성능 향상 — 원래(회색) · 고친 SQL(probe) 막대, 큰 숫자 셋, 바인드마다 같은 눈금 */
.pf{margin-top:14px;padding:18px 20px 16px;border-radius:12px;background:var(--sheet);box-shadow:inset 0 0 0 1px var(--rule)}
.pf h2{margin:0 0 12px;font-size:14px;font-weight:700}
.pf h2 small{margin-left:8px;font-size:12px;font-weight:400;color:var(--ink-3)}
.pf-hero{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:16px}
.pf-hero div{padding:12px 14px;border-radius:10px;background:var(--well);min-width:0}
.pf-hero b{display:block;font-size:24px;line-height:1.2;font-weight:750;letter-spacing:-.01em}
.pf-hero b.txt{font-size:17px;line-height:1.45}
.pf-hero b.warn{color:var(--warn)}
.pf-hero span{display:block;margin-top:4px;font-size:12px;color:var(--ink-2);overflow-wrap:anywhere}
.pf-hero code{font:600 11.5px var(--mono);color:var(--ink)}
.pf-key{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0 0 6px;font-size:12px;color:var(--ink-2)}
.pf-key i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.pf-key .pf-note{color:var(--ink-3)}
.pf-c0{background:#b3bac8}.pf-c1{background:var(--probe)}.pf-est{opacity:.55}
.pf-m{display:grid;grid-template-columns:112px minmax(0,1fr) 128px;gap:4px 12px;align-items:center;padding:8px 0;border-top:1px solid var(--rule)}
.pf-key+.pf-m{border-top:0}
.pf-m .lab{font-size:12.5px;font-weight:600}
.pf-m .lab small{display:block;font-size:11px;font-weight:400;color:var(--ink-3)}
.pf-bars{display:grid;gap:2px}
.pf-bar{height:12px;border-radius:0 4px 4px 0;min-width:3px}
.pf-m .val{font-size:12px;color:var(--ink-2);text-align:right;line-height:1.35}
.pf-m .val b{color:var(--ink)}
.pf-m .val .ok{color:var(--pass);font-weight:650}.pf-m .val .warn{color:var(--warn);font-weight:650}
.pf-zero{margin:6px 0 0;padding:8px 12px;border-radius:8px;background:var(--well);font-size:12px;color:var(--ink-2)}
.pf-zero b{color:var(--ink)}
.pf-binds{margin-top:16px}
.pf-binds h3{margin:0 0 8px;font-size:12.5px;font-weight:650}
.pf-binds h3 small{font-weight:400;color:var(--ink-3);margin-left:6px}
.pf-b{display:grid;grid-template-columns:112px minmax(0,1fr);gap:4px 12px;align-items:center;padding:5px 0}
.pf-b .lab{font-size:12px;color:var(--ink-2);min-width:0;overflow-wrap:anywhere}
.pf-b .lab b{display:block;color:var(--ink);font-weight:600}
.pf-t{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--ink-2)}
.pf-t .pf-bar{height:10px}
.pf-t b{color:var(--ink)}
.pf-axis{display:grid;grid-template-columns:112px minmax(0,1fr);gap:12px;font-size:10.5px;color:var(--ink-3)}
.pf-axis div{display:flex;justify-content:space-between;border-top:1px solid var(--rule-strong);padding-top:3px}
@media (prefers-color-scheme:dark){.pf-c0{background:#4a5266}}
@media (max-width:640px){.pf-hero{grid-template-columns:minmax(0,1fr)}.pf-m{grid-template-columns:88px minmax(0,1fr) 112px}.pf-b,.pf-axis{grid-template-columns:88px minmax(0,1fr)}}
@page{size:A4;margin:14mm}
@media print{
  :root{--paper:#ffffff;--sheet:#ffffff;--well:#f5f6f9;--rule:rgba(20,28,46,.10);--rule-strong:rgba(20,28,46,.18);--ink:#141a29;--ink-2:#566077;--ink-3:#6b7488;--probe:#2d4fd6;--probe-wash:#eef1fd;--pass:#167a3f;--pass-wash:#e4f5ea;--bad:#c0332b;--bad-wash:#fdecea;--warn:#8a5200;--warn-wash:#fff6e8}
  html,body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{font-size:12px}
  article{max-width:none;margin:0;padding:0;border-radius:0;box-shadow:none}
  .sec{break-inside:avoid;padding-top:18px;margin-top:18px}
  .sec.long{break-inside:auto}
  .pf-c0{background:#b3bac8}
  .pf{break-inside:avoid}
  .sum,.blk,.tries li,.diff tr,.plan .row,.cmp tr,.rules .r,.impact .r{break-inside:avoid}
  .concl{font-size:16px}
  .pts li{font-size:12.5px}
  .diff{font-size:10.5px}
  .diff td.n{width:24px}
  details.full summary{display:none}
  details.full .pair{grid-template-columns:minmax(0,1fr);gap:8px}
  pre.raw{font-size:9px;white-space:pre-wrap;overflow:visible;overflow-wrap:anywhere;padding:8px}
  .cmp th,.cmp td{padding:7px 6px;font-size:11.5px}
  .cmp td{white-space:nowrap}
  .cmp td.set{white-space:normal}
  .cmp td small{white-space:nowrap}
  .foot{break-inside:avoid}
}
`

const fmt = (n: number): string => n.toLocaleString('en-US')
/** 줄어든 비율(%) — 남은 것이 있는데 100 으로 반올림되면 소수 한 자리(99.7), 0 이 됐을 때만 100 */
export const pct = (from: number, to: number): number => {
  if (from === 0) return 0
  const drop = ((from - to) / from) * 100
  return to > 0 && drop >= 99 ? Math.min(Math.round(drop * 10) / 10, 99.9) : Math.round(drop)
}
/** 중앙값 — 짝수 개면 가운데 두 값의 평균. step 단위로 반올림한다(시간은 0.1ms, 블록은 1) */
export const median = (values: number[], step = 1): number => {
  const sorted = [...values].sort((x, y) => x - y)
  const mid = Math.floor(sorted.length / 2)
  const value = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  // 0.1 을 곱하면 0.6000000000000001 이 되므로 1 보다 작은 단위는 나눠서 돌린다
  const units = Math.round(value / step)
  return step < 1 ? units / Math.round(1 / step) : units * step
}
export interface Metric { before: number; after: number }
/** 원래 → 고친 SQL 의 지표 — 시간은 늘 있고, 나머지는 모든 바인드 묶음에 있을 때만 */
export interface Metrics { ms: Metric; buffers?: Metric; disk?: Metric; pgaKb?: Metric; tempKb?: Metric }
export function compareMetrics(sets: CompareSet[]): Metrics {
  const of = (key: 'buffers' | 'disk' | 'pgaKb' | 'tempKb'): Metric | undefined =>
    sets.every((set) => set.original[key] !== undefined && set.candidate[key] !== undefined)
      ? { before: median(sets.map((set) => set.original[key]!)), after: median(sets.map((set) => set.candidate[key]!)) }
      : undefined
  const [buffers, disk, pgaKb, tempKb] = [of('buffers'), of('disk'), of('pgaKb'), of('tempKb')]
  return {
    ms: { before: median(sets.map((set) => set.original.ms), 0.1), after: median(sets.map((set) => set.candidate.ms), 0.1) },
    ...(buffers && { buffers }), ...(disk && { disk }), ...(pgaKb && { pgaKb }), ...(tempKb && { tempKb }),
  }
}
/** 고친 SQL 을 "성공"으로 받는 기준 — 시간이나 읽은 블록이 이만큼 줄고, 오차(5ms · 100블록)를 넘어야 한다. 스킬의 기준과 같다 */
export const GAIN = { ratio: 0.2, ms: 5, buffers: 100 }
/** 나아졌는가(gain)와, 그 대가로 크게 늘어난 것(costs — 블록 · 디스크 10% 넘게, Temp 가 새로 생기거나 10% 넘게, PGA 2배 넘게 · 1MB 이상) */
export function judgeGain(metrics: Metrics): { gain: boolean; costs: string[] } {
  const dropped = (metric: Metric | undefined, floor: number): boolean => !!metric && metric.before - metric.after >= floor && metric.before - metric.after >= metric.before * GAIN.ratio
  const grew = (metric: Metric | undefined, floor: number): boolean => !!metric && metric.after - metric.before > floor && metric.after > metric.before * 1.1
  const { buffers, disk, pgaKb, tempKb } = metrics
  const costs = [
    grew(buffers, GAIN.buffers) && `more buffers (${buffers!.before} -> ${buffers!.after})`,
    grew(disk, GAIN.buffers) && `more disk reads (${disk!.before} -> ${disk!.after})`,
    tempKb && tempKb.after > tempKb.before && (tempKb.before === 0 || tempKb.after > tempKb.before * 1.1) && `temp spill (${tempKb.before} -> ${tempKb.after} KB)`,
    pgaKb && pgaKb.after > pgaKb.before * 2 && pgaKb.after - pgaKb.before >= 1024 && `more PGA (${pgaKb.before} -> ${pgaKb.after} KB)`,
  ].filter((cost): cost is string => typeof cost === 'string')
  return { gain: dropped(metrics.ms, GAIN.ms) || dropped(buffers, GAIN.buffers), costs }
}
/** KB → 사람이 읽는 크기 */
const size = (kb: number): string => (kb === 0 ? '0' : kb >= 1024 ? `${fmt(Math.round((kb / 1024) * 10) / 10)}MB` : `${fmt(kb)}KB`)
const pad = (value: number): string => String(value).padStart(2, '0')
const DB_LABEL = { oracle: 'Oracle' } as const
const LEVEL: Record<Level, [string, string]> = { low: ['낮음', 'ok'], medium: ['보통', 'warn'], high: ['높음', 'bad'], unknown: ['확인 못 함', 'off'] }
const STEP: Record<TryStep, [string, string]> = { rewrite: ['①', 'SQL 고쳐 쓰기'], hint: ['②', '힌트'], index: ['③', '인덱스'], structure: ['④', '구조'] }
const TRY: Record<TryResult, [string, string]> = { not_applicable: ['해당 없음', 'off'], no_effect: ['효과 없음', 'off'], exists: ['이미 있음', 'off'], proposed: ['제안', 'tint'], improved: ['개선됨', 'ok'], check: ['확인 필요', 'warn'] }
const RULE: Record<RuleStatus, [string, string]> = { applied: ['적용', 'ok'], already: ['이미 지킴', 'off'], failed: ['적용했으나 결과가 달라짐', 'bad'], not_fixed: ['해당하나 고치지 않음', 'warn'] }

/** 파일 이름과 시각에 쓰는 YYYYMMDD-HHMMSS (이 PC 의 시각) */
export const stamp = (date: Date): string => `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
const when = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`

export interface RenderContext {
  at: Date
  /** 결과서에 넣으면 안 되는 값(hiddenValues) */
  hide?: string[]
}

/** 몇 배 — 10 배 넘으면 정수, 아래는 소수 한 자리 */
const times = (big: number, small: number): string => {
  const ratio = big / small
  return ratio >= 10 ? fmt(Math.round(ratio)) : String(Math.round(ratio * 10) / 10)
}
/** 블록 → 크기(8KB 블록 기준) */
const BLOCK_KB = 8
/** 실행계획 연산을 짧은 말로 — 큰 숫자 칸의 제목 */
const opWord = (op: string): string => {
  const o = op.toUpperCase()
  if (/TABLE ACCESS (STORAGE )?FULL/.test(o)) return '전체 스캔'
  if (/INDEX (FAST )?FULL SCAN/.test(o)) return '인덱스 전체'
  if (/INDEX /.test(o)) return '인덱스'
  if (/HASH JOIN/.test(o)) return '해시 조인'
  if (/NESTED LOOPS/.test(o)) return 'NL 조인'
  if (/MERGE JOIN/.test(o)) return '머지 조인'
  if (/SORT/.test(o)) return '정렬'
  return op.split(/\s+/).slice(0, 3).join(' ')
}
/** 눈금 끝 — 1 · 2 · 5 × 10^n 중 최댓값 이상인 첫 값 */
const niceMax = (value: number): number => {
  if (value <= 0) return 1
  const base = 10 ** Math.floor(Math.log10(value))
  return ([1, 2, 5, 10].map((m) => m * base).find((m) => m >= value) ?? 10 * base)
}

/** 성능 향상 — 대표 세트(pick)의 시간 · 블록 · 비용을 원래 = 100% 막대로, 바인드마다 시간을 같은 눈금으로, 실행계획에서 바뀐 첫 줄을 한 칸으로.
 *  숫자는 compare · explain 이 낸 것만 쓰고, 말(빨라짐 · 늘어남)은 숫자에서 정한다 — AI 가 쓰는 글이 아니다 */
function perfBlock(input: ReportInput, pick: CompareSet | undefined, ok: boolean, clean: (text: string) => string): string {
  if (!pick) return ''
  const at = input.compare.indexOf(pick) + 1
  const [t0, t1] = [pick.original.ms, pick.candidate.ms]
  const change = t0 === 0 ? 0 : (t1 - t0) / t0
  const flat = Math.abs(change) < 0.05
  const speed = flat
    ? '<b>차이 없음</b>'
    : change < 0
      ? `<b>${t1 > 0 && t0 / t1 >= 2 ? `${times(t0, t1)}배 빠름` : `${Math.round(-change * 100)}% 빠름`}</b>`
      : `<b class="warn">${t0 > 0 && t1 / t0 >= 2 ? `${times(t1, t0)}배 느려짐` : `${Math.round(change * 100)}% 느려짐`}</b>`
  const tiles = [`<div>${speed}<span>${fmt(t0)} ms → ${fmt(t1)} ms (바인드 ${at})</span></div>`]
  const [b0, b1] = [pick.original.buffers, pick.candidate.buffers]
  if (b0 !== undefined && b1 !== undefined) {
    const big = b0 === b1 || (b0 > 0 && Math.abs(b1 - b0) / b0 < 0.05)
      ? '<b>차이 없음</b>'
      : b1 < b0
        ? `<b>${b1 > 0 && b0 / b1 >= 2 ? `${times(b0, b1)}분의 1` : `${pct(b0, b1)}% 줄어듦`}</b>`
        : `<b class="warn">${b0 > 0 && b1 / b0 >= 2 ? `${times(b1, b0)}배로 늘어남` : `${b0 === 0 ? '새로 읽음' : `${Math.round(((b1 - b0) / b0) * 100)}% 늘어남`}`}</b>`
    tiles.push(`<div>${big}<span>읽은 데이터 약 ${size(b0 * BLOCK_KB)} → ${size(b1 * BLOCK_KB)}<br>(블록 ${fmt(b0)} → ${fmt(b1)}, 8KB 기준)</span></div>`)
  }
  const moved = (input.plan ?? []).find((item) => item.changed ?? (item.before.op !== item.after.op || item.before.detail !== item.after.detail))
  if (moved) {
    const [w0, w1] = [opWord(moved.before.op), opWord(moved.after.op)]
    const bare = (op: string): string => clean(op.replace(/\b[A-Z0-9_$#]+\.(?=[A-Z0-9_$#])/gi, ''))
    tiles.push(`<div><b class="txt">${w0 === w1 ? '실행계획 바뀜' : `${clean(w0)} → ${clean(w1)}`}</b><span>${clean(moved.what)}<br><code>${bare(moved.before.op)}</code> → <code>${bare(moved.after.op)}</code></span></div>`)
  }

  // 항목마다 원래 = 100% (늘었으면 큰 쪽 = 100%)
  const row = (label: string, note: string, before: number, after: number, show: (n: number) => string, est = false): string => {
    const top = Math.max(before, after) || 1
    const same = before === after || (before > 0 && Math.abs(after - before) / before < 0.05)
    const word = same ? '<span>차이 없음</span>' : after < before ? `<span class="${ok ? 'ok' : ''}">${pct(before, after)}% 줄어듦</span>` : `<span class="warn">${before === 0 ? '새로 생김' : `${Math.round(((after - before) / before) * 100)}% 늘어남`}</span>`
    const bar = (n: number, cls: string): string => `<div class="pf-bar ${cls}${est ? ' pf-est' : ''}" style="width:${Math.round((n / top) * 1000) / 10}%"></div>`
    return `<div class="pf-m"><div class="lab">${label}<small>${note}</small></div><div class="pf-bars" aria-hidden="true">${bar(before, 'pf-c0')}${bar(after, 'pf-c1')}</div><div class="val">${show(before)} → <b>${show(after)}</b><br>${word}</div></div>`
  }
  const rows = [row('실측 시간', `바인드 ${at} · 중앙값`, t0, t1, (n) => `${fmt(n)} ms`)]
  if (b0 !== undefined && b1 !== undefined) rows.push(row('읽은 블록', '8KB 묶음 · 한 번 실행', b0, b1, fmt))
  if (input.cost) rows.push(row('비용', '예상값 · 실측 아님', input.cost.before, input.cost.after, fmt, true))
  // 디스크 · PGA · Temp — 쓴 것은 막대로, 둘 다 0 인 것은 한 줄로 뜻을 적는다
  const extra: [string, string, 'disk' | 'pgaKb' | 'tempKb', (n: number) => string, string][] = [
    ['디스크 읽기', '캐시에 없어 디스크에서 읽은 블록', 'disk', fmt, '캐시에서만 읽음'],
    ['PGA', '정렬 · 해시에 쓴 메모리', 'pgaKb', size, '정렬 · 해시 메모리 안 씀'],
    ['Temp', '메모리가 모자라 디스크로 넘긴 양', 'tempKb', size, '임시 공간(디스크) 안 씀'],
  ]
  const zeros: [string, string][] = []
  for (const [label, note, key, show, zero] of extra) {
    const [x0, x1] = [pick.original[key], pick.candidate[key]]
    if (x0 === undefined || x1 === undefined) continue
    if (x0 === 0 && x1 === 0) zeros.push([label, zero])
    else rows.push(row(label, note, x0, x1, show))
  }
  const zeroLine = zeros.length
    ? `<p class="pf-zero"><b>${zeros.map(([label]) => label).join(' · ')} ${zeros.length > 1 ? '모두 ' : ''}0 → 0</b> — 원래 · 고친 SQL 둘 다 ${zeros.map(([, text]) => text).join(', ')}</p>`
    : ''

  // 바인드마다 실측 시간 — 같은 눈금
  const sets = input.compare
  const end = niceMax(Math.max(...sets.flatMap((set) => [set.original.ms, set.candidate.ms])))
  const w = (n: number): string => `${Math.round((n / end) * 1000) / 10}%`
  const ticks = [0, 1, 2, 3, 4].map((i) => fmt(Math.round((end * i) / 4 * 100) / 100))
  const binds = sets.length > 1
    ? `<div class="pf-binds"><h3>바인드 값마다 실측 시간<small>같은 눈금(ms) — 값이 달라도 고르게 나아졌는지</small></h3>${sets
        .map((set, i) => `<div class="pf-b"><div class="lab"><b>바인드 ${i + 1}</b>${clean(maskLabel(set.label, set.binds))}</div><div aria-label="원래 ${fmt(set.original.ms)} ms, 고친 SQL ${fmt(set.candidate.ms)} ms"><div class="pf-t"><div class="pf-bar pf-c0" style="width:${w(set.original.ms)}"></div>${fmt(set.original.ms)}</div><div class="pf-t"><div class="pf-bar pf-c1" style="width:${w(set.candidate.ms)}"></div><b>${fmt(set.candidate.ms)}</b></div></div></div>`)
        .join('')}<div class="pf-axis" aria-hidden="true"><span></span><div>${ticks.map((t, i) => `<span>${t}${i === 4 ? ' ms' : ''}</span>`).join('')}</div></div></div>`
    : ''

  return `<section class="pf" aria-label="성능 향상"><h2>성능 향상<small>바인드 ${sets.length}개로 원래 · 고친 SQL 을 실제로 돌린 값 (데우기 뒤 3번의 중앙값)</small></h2>
    <div class="pf-hero">${tiles.join('')}</div>
    <div class="pf-key"><span><i class="pf-c0"></i>원래 SQL</span><span><i class="pf-c1"></i>고친 SQL</span><span class="pf-note">막대는 항목마다 큰 쪽 = 100%</span></div>
    ${rows.join('')}${zeroLine}${binds}</section>`
}

export function renderReport(input: ReportInput, context: RenderContext): string {
  const hide = context.hide ?? []
  const clean = (text: string): string => esc(scrub(text, hide))
  const ok = input.verdict === 'ok'
  const keep = input.verdict === 'keep'
  const dbName = DB_LABEL[input.db]
  const differing = input.compare.filter((set) => !same(set))
  const sameCount = input.compare.length - differing.length

  const head = `<header class="head">
    <div class="eyebrow"><span class="lbl">SQL 튜닝 최종 결과서</span>${input.kind ? `<span class="chip off">${clean(input.kind)}</span>` : ''}</div>
    <h1>${clean(input.target)}</h1>
    <dl class="facts">
      <div><dt>프로젝트</dt><dd>${input.project ? clean(input.project) : '-'}</dd></div>
      <div><dt>DB</dt><dd>${dbName}<small>${input.connection ? `연결 ${clean(input.connection)} · ` : ''}${input.schema ? `스키마 ${clean(input.schema)} · ` : ''}개발 DB</small></dd></div>
      <div><dt>시각</dt><dd>${when(context.at)}</dd></div>
      ${input.source ? `<div class="src"><dt>요청한 SQL 의 출처</dt><dd><code>${clean(input.source.file)}${input.source.line ? `:${input.source.line}` : ''}</code></dd></div>` : ''}
    </dl>
  </header>`

  // 맨 위 숫자 — 실측 시간은 compare 표에 실제로 있는 한 줄을 그대로 쓴다(여러 세트의 중앙값은 표 어디에도 없는 숫자라 쓰지 않는다).
  // 대표 세트: 행 수 상한에 걸리지 않은 세트 중 원래 SQL 이 가장 느렸던 것(느림이 드러난 곳). 모두 걸렸으면 전체에서 가장 느린 것
  const uncapped = input.compare.filter((set) => !set.partial)
  const pick = (uncapped.length ? uncapped : input.compare).reduce<CompareSet | undefined>((slow, set) => (!slow || set.original.ms > slow.original.ms ? set : slow), undefined)
  const timeCell = (() => {
    if (!pick) return '<div><dt>실측 시간</dt><dd>-</dd><span class="sub">compare 결과가 없습니다</span></div>'
    const [t0, t1] = [pick.original.ms, pick.candidate.ms]
    const change = t0 === 0 ? 0 : (t1 - t0) / t0
    const sub = Math.abs(change) < 0.05 ? '차이 없음(5% 안)' : `${Math.round(Math.abs(change) * 100)}% ${change < 0 ? '빨라짐' : '느려짐'}`
    const tone = Math.abs(change) < 0.05 ? '' : change < 0 ? (ok ? 'ok' : '') : 'warn'
    return `<div><dt>실측 시간</dt><dd><span class="was">${fmt(t0)}</span> <span class="arrow">→</span> ${fmt(t1)} <small>ms</small></dd><span class="sub ${tone}">바인드 ${input.compare.indexOf(pick) + 1} 기준 · ${sub}</span></div>`
  })()
  const costCell = (() => {
    if (!input.cost) return '<div><dt>비용 (예상)</dt><dd>-</dd><span class="sub">실행계획 비용이 없습니다</span></div>'
    const { before, after } = input.cost
    const [cls, sub, tone] = after < before ? ['', `${pct(before, after)}% 줄어듦`, 'ok'] : after > before ? ['up', '오히려 늘어남', 'warn'] : ['', '같음', '']
    return `<div><dt>비용 (예상)</dt><dd><span class="was">${fmt(before)}</span> <span class="arrow">→</span> <span class="${cls}">${fmt(after)}</span></dd><span class="sub ${tone}">${sub}</span></div>`
  })()
  // 같은 대표 세트의 다른 측정값 — 읽은 블록(Oracle 판단의 첫 기준) · 디스크 · PGA · Temp. compare 가 찍지 않았으면(권한 없음 · 옛 결과) 칸을 뺀다
  const measured = (label: string, key: 'buffers' | 'disk' | 'pgaKb' | 'tempKb', show: (value: number) => string): string => {
    const [before, after] = [pick?.original[key], pick?.candidate[key]]
    if (before === undefined || after === undefined) return ''
    const change = before === after ? '변화 없음' : before === 0 ? '새로 생김' : Math.abs(after - before) / before < 0.05 ? '차이 없음(5% 안)' : after < before ? `${pct(before, after)}% 줄어듦` : `${Math.round(((after - before) / before) * 100)}% 늘어남`
    const tone = after > before && change !== '차이 없음(5% 안)' ? 'warn' : ok && after < before && change !== '차이 없음(5% 안)' ? 'ok' : ''
    return `<div><dt>${label}</dt><dd><span class="was">${show(before)}</span> <span class="arrow">→</span> ${show(after)}</dd><span class="sub ${tone}">${change}</span></div>`
  }
  const blockCell = measured('읽은 블록', 'buffers', fmt)
  const resultCell = `<div><dt>결과 일치</dt><dd class="${differing.length ? 'bad' : ''}">${sameCount} / ${input.compare.length} <small>바인드</small></dd><span class="sub ${differing.length ? 'bad' : 'ok'}">${differing.length ? `${differing.length}개에서 행 수 · 체크섬이 다름` : '행 수 · 체크섬 모두 같음'}</span></div>`
  /** 요약 한 줄 — 이스케이프한 뒤 `이름` 만 코드 모양으로 */
  const inline = (text: string): string => clean(text).replace(/`([^`]+)`/g, '<code>$1</code>')
  const summary = `<section class="sum" aria-label="결론">
    <div class="ruling">${ok ? '<span class="chip ok">개선 성공</span>' : keep ? '<span class="chip off">원래 SQL 유지</span>' : '<span class="chip warn">적용 보류</span>'}<p class="concl">${inline(input.conclusion)}</p></div>
    <dl class="nums">${resultCell}${timeCell}${blockCell}${costCell}</dl>
  </section>`
  const points = (id: string, title: string, items: string[] | undefined, cls = ''): string =>
    items?.length ? `<section class="blk" aria-labelledby="${id}"><h2 class="bh" id="${id}">${title}</h2><ul class="pts ${cls}">${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ul></section>` : ''
  const tried = [...input.tried].sort((x, y) => TRY_STEPS.indexOf(x.step) - TRY_STEPS.indexOf(y.step))
  const triedSec = `<section class="blk" aria-labelledby="b-try"><h2 class="bh" id="b-try">시도한 것</h2><ol class="tries">${tried
    .map((item) => `<li><span class="n">${STEP[item.step][0]}</span><b>${STEP[item.step][1]}</b><span class="chip ${TRY[item.result][1]}">${TRY[item.result][0]}</span><span class="why">${inline(item.note)}</span></li>`)
    .join('')}</ol></section>`
  const top = `${summary}${perfBlock(input, pick, ok, clean)}${points('b-why', '원인', input.causes)}${triedSec}${points('b-next', '다음에 할 일', input.next, 'todo')}
  <div class="detail-hd"><span>상세</span><small>아래는 도구가 낸 원자료입니다</small></div>`

  const rows = diffLines(scrub(input.original_sql, hide), scrub(input.candidate_sql, hide))
  const changed = rows.filter((row) => row.kind !== 'same').length
  const diffBody = rows
    .map((row) => {
      const [l, r] = row.kind === 'chg' ? markWords(row.left, row.right) : [esc(row.left), esc(row.right)]
      const left = row.kind === 'add' ? '<td class="n"></td><td class="mk l"></td><td class="l empty"></td>' : `<td class="n">${row.ln}</td><td class="mk l">${row.kind === 'chg' || row.kind === 'del' ? '−' : ''}</td><td class="l">${l}</td>`
      const right = row.kind === 'del' ? '<td class="n"></td><td class="mk r"></td><td class="r empty"></td>' : `<td class="n rn">${row.rn}</td><td class="mk r">${row.kind === 'chg' || row.kind === 'add' ? '+' : ''}</td><td class="r">${r}</td>`
      return `<tr class="${row.kind}">${left}<td class="g"></td>${right}</tr>`
    })
    .join('')
  const diff = `<section class="sec long" aria-labelledby="s3"><div class="h"><h2 id="s3"><span class="no">01</span>고쳐 쓴 SQL</h2><span class="meta">${ok ? '' : keep ? '<span class="chip off">적용 안 함</span> ' : '<span class="chip warn">적용 보류</span> '}${changed ? `바뀐 곳 ${changed}줄 (색 · +/− 표시)` : '바뀐 곳 없음'}</span></div>
    <div class="cols"><span>원래 <span class="chip off">전</span></span><span>고친 SQL <span class="chip ${ok ? 'ok' : keep ? 'off' : 'warn'}">후</span></span></div>
    <table class="diff" aria-label="원래 SQL 과 고친 SQL 비교"><colgroup><col style="width:30px"><col style="width:16px"><col><col style="width:10px"><col style="width:30px"><col style="width:16px"><col></colgroup><tbody>${diffBody}</tbody></table>
    ${input.diff_note ? `<p class="note">${inlineMarks(clean(input.diff_note))}</p>` : ''}</section>`

  const plan = input.plan ?? []
  const planRows = plan
    .map((item) => {
      const hot = item.changed ?? (item.before.op !== item.after.op || item.before.detail !== item.after.detail)
      const cell = (side: PlanSide, cls: string, label: string): string => `<div class="op ${cls} ${hot ? '' : 'same'}" data-side="${label}"><code>${clean(side.op)}</code>${side.detail ? `<small>${clean(side.detail)}</small>` : ''}</div>`
      return `<div class="row ${hot ? 'hot' : ''}"><div class="what">${clean(item.what)}</div>${cell(item.before, 'b', '전')}${cell(item.after, 'a', '후')}</div>`
    })
    .join('')
  const hotCount = plan.filter((item) => item.changed ?? (item.before.op !== item.after.op || item.before.detail !== item.after.detail)).length
  // 전후 색 — 실제로 좋아졌을 때(비용이 줄었을 때, 비용이 없으면 ok 일 때)만 전=빨강 · 후=초록. 늘었으면 후를 주의색, 아니면 둘 다 중립
  const improved = input.cost ? input.cost.after < input.cost.before : ok
  const tone = improved ? '' : input.cost && input.cost.after > input.cost.before ? 'flat worse' : 'flat'
  const planTable = plan.length ? `<div class="plan ${tone}" role="table" aria-label="실행계획 핵심 줄 비교"><div class="row hd" role="row"><div>무엇을</div><div>전</div><div>후</div></div>${planRows}</div>` : ''
  const full = input.plan_full
    ? `<details class="full" open><summary>전체 실행계획</summary><div class="pair"><div><div class="pairlbl">전</div><pre class="raw">${clean(input.plan_full.before)}</pre></div><div><div class="pairlbl">후</div><pre class="raw">${clean(input.plan_full.after)}</pre></div></div></details>`
    : ''
  const planSec = `<section class="sec" aria-labelledby="s4"><div class="h"><h2 id="s4"><span class="no">02</span>실행계획 전후</h2><span class="meta">${plan.length ? `핵심 ${hotCount}곳이 달라짐 · ` : ''}실행하지 않고 계획만 본 값(explain)</span></div>
    ${planTable}${full}${plan.length || full ? '' : '<div class="empty"><b>실행계획을 넣지 않았습니다</b><p>explain 결과가 이 결과서에 없습니다.</p></div>'}</section>`

  const cmpRows = input.compare
    .map((set, at) => {
      const eq = same(set)
      const diffRows = set.original.rows - set.candidate.rows
      const plus = (side: RunSide): string => `${fmt(side.rows)}${set.partial ? '+' : ''}`
      return `<tr class="${eq ? '' : 'differ'}"><td class="set"><b>바인드 ${at + 1} · ${clean(maskLabel(set.label, set.binds))}</b><span>${clean(maskBinds(set.binds))}</span></td>
      <td data-k="원래 행 수">${plus(set.original)}</td><td class="sum" data-k="원래 체크섬">${clean(set.original.checksum)}</td><td data-k="원래 시간">${fmt(set.original.ms)} ms${set.original.buffers !== undefined ? `<small>${fmt(set.original.buffers)} 블록</small>` : ''}</td>
      <td class="sep after ${eq ? '' : 'rowsdiff'}" data-k="고친 행 수">${plus(set.candidate)}${diffRows === 0 ? '' : `<small>${diffRows > 0 ? '−' : '+'}${fmt(Math.abs(diffRows))}행</small>`}</td><td class="sum ${eq ? '' : 'diffsum'}" data-k="고친 체크섬">${clean(set.candidate.checksum)}</td><td class="after" data-k="고친 시간">${fmt(set.candidate.ms)} ms<small>${set.candidate.ms <= set.original.ms ? `${pct(set.original.ms, set.candidate.ms)}% 빨라짐` : `${pct(set.candidate.ms, set.original.ms)}% 느려짐`}</small></td>
      <td class="v sep">${eq ? '<span class="chip ok">✓ 같음</span>' : '<span class="chip bad">✕ 다름</span>'}</td></tr>`
    })
    .join('')
  const partial = input.compare.some((set) => set.partial)
  const comboLabel: Record<ComboResult, string> = { better: '<span class="chip ok">좋아짐</span>', same: '<span class="chip off">같음</span>', worse: '<span class="chip bad">나빠짐</span>' }
  const comboTable = input.combinations?.length
    ? `<table class="cmp"><thead><tr class="g"><th class="set" style="text-align:left">조건 조합</th><th>전후</th><th style="text-align:left">비고</th></tr></thead><tbody>${input.combinations.map((item) => `<tr class="${item.result === 'worse' ? 'differ' : ''}"><td class="set"><b>${clean(item.label)}</b></td><td class="v">${comboLabel[item.result]}</td><td>${item.note ? clean(item.note) : ''}</td></tr>`).join('')}</tbody></table>`
    : ''
  const cmp = `<section class="sec long" aria-labelledby="s5"><div class="h"><h2 id="s5"><span class="no">03</span>결과 동일 확인</h2><span class="meta">바인드 값 ${input.compare.length}개로 원래 · 고친 SQL 을 실제로 실행 (compare)</span></div>
    ${comboTable}<table class="cmp"><thead><tr class="g"><th class="set" rowspan="2" style="text-align:left">바인드 값</th><th colspan="3">원래</th><th colspan="3" class="sep">고친 SQL</th><th rowspan="2" class="sep">결과</th></tr>
      <tr class="s"><th>행 수</th><th>체크섬</th><th>시간</th><th class="sep">행 수</th><th>체크섬</th><th>시간</th></tr></thead><tbody>${cmpRows}</tbody></table>
    <p class="cmp-foot"><span>행 수 · 체크섬 · 걸린 시간 · 읽은 블록 · 디스크 · PGA · Temp 만 기록합니다. 모두 데우기 뒤 반복 실행의 중앙값이라, 디스크 읽기가 0 이면 캐시에서 다 읽었다는 뜻입니다. <b style="color:var(--ink-2);font-weight:600">데이터 행은 이 결과서에 담지 않습니다.</b></span><span>바인드 값 중 문자열은 길이만 적었습니다.</span>${partial ? '<span>행 수 뒤의 + 는 행 수 상한까지만 읽었다는 뜻입니다.</span>' : ''}</p></section>`

  const indexSec = (): string => {
    const i = input.index
    if (!i) {
      const why = ok ? 'SQL 을 고치는 것만으로 충분했습니다. 인덱스 변경은 제안하지 않습니다.' : keep ? '원래 SQL 을 그대로 두며, 인덱스 변경도 제안하지 않습니다.' : 'SQL 의 결과가 아직 확정되지 않았습니다. 고친 SQL 이 정해진 뒤에 인덱스를 다시 살펴봅니다.'
      return `<section class="sec" aria-labelledby="s6"><div class="h"><h2 id="s6"><span class="no">04</span>인덱스 제안</h2><span class="meta">제안만 — 실행하지 않음</span></div>
    <div class="empty"><b>이번에는 제안이 없습니다</b><p>${why}</p></div></section>`
    }
    const row = (name: string, level: Level, note: string): string => `<div class="r"><div class="k">${name}<span class="chip ${LEVEL[level][1]}">${LEVEL[level][0]}</span></div><p class="t">${clean(note)}</p></div>`
    const effect = i.effect_verified
      ? `<div class="r"><div class="k">예상 효과<span class="chip ok">확인함</span></div><p class="t">${clean(i.effect_note ?? '')}</p></div>`
      : `<div class="r"><div class="k">예상 효과<span class="chip off">확인 못 함</span></div><p class="t">${clean(i.effect_note ?? '만들기 전이라 실행계획으로 효과를 확인하지 못했습니다.')}</p></div>`
    return `<section class="sec" aria-labelledby="s6"><div class="h"><h2 id="s6"><span class="no">04</span>인덱스 제안</h2><span class="meta">${ok ? '' : '<span class="chip off">원래 SQL 기준</span> '}영향 확인(impact_check)까지 한 결과</span></div>
    <div class="ddl"><span class="chip warn">제안만 · 실행하지 않음</span><code>${clean(i.ddl)}</code></div>
    <div class="impact">${row('쓰기 부하', i.write_load.level, i.write_load.note)}${row('기존 쿼리 영향', i.other_queries.level, i.other_queries.note)}${effect}</div></section>`
  }

  const rulesSec = (): string => {
    const head8 = '<section class="sec" aria-labelledby="s8"><div class="h"><h2 id="s8"><span class="no">05</span>근거 — 적용한 사내 표준</h2>'
    if (!input.standard) {
      return `${head8}<span class="meta">표준 판정 없음</span></div>
    <div class="empty"><b>표준 판정 없음</b><p>이 프로젝트에 사내 SQL 표준이 설치되어 있지 않아 규칙 번호로 근거를 달지 않았습니다.</p></div></section>`
    }
    const list = input.rules ?? []
    const items = list
      .map((rule) => {
        const [label, tone] = RULE[rule.status]
        return `<div class="r"><b>${clean(rule.id)}</b><span class="tx">${clean(rule.text)}</span><em><span class="chip ${tone}">${tone === 'ok' ? '✓ ' : tone === 'bad' ? '✕ ' : ''}${label}</span></em>${rule.where ? `<span class="where">${clean(rule.where)}</span>` : ''}</div>`
      })
      .join('')
    const total = input.standard.rules_total
    return `${head8}<span class="meta">규칙 번호는 표준 문서의 번호입니다</span></div>
    ${items ? `<div class="rules">${items}</div>` : '<div class="empty"><b>해당하는 규칙이 없습니다</b><p>표준은 있었지만 이번 SQL 에 적용되는 규칙을 찾지 못했습니다.</p></div>'}
    <p class="src-line">표준 파일 <code>${clean(input.standard.file)}</code>${total !== undefined ? ` (규칙 ${total}개 중 ${list.length}개 해당)` : ''}</p></section>`
  }

  const limits = [
    `<b>개발 DB 기준</b>입니다. 운영 DB 의 데이터 양 · 통계가 다르면 실행계획과 시간이 달라질 수 있습니다.`,
    `<b>비용</b>은 ${input.db === 'oracle' ? '옵티마이저' : '플래너'}의 예상값이고, <b>실측 시간</b>은 DB 캐시의 영향을 받습니다.`,
    `결과 비교는 <b>바인드 값 ${input.compare.length}개</b>로 했습니다. ${ok ? '다른 값에서도 같다는 보장은 아닙니다.' : '같은 값만 골랐다면 차이를 놓쳤을 수 있습니다.'}`,
  ]
  const li = (text: string, html = false): string => `<li>${html ? text : clean(text)}</li>`
  const unknown = [...(keep ? [] : [li('고친 SQL 을 코드에 옮긴 뒤의 동작(코드는 바꾸지 않았습니다)')]), ...(input.index ? [li('인덱스를 만든 뒤의 실행계획과 쓰기 속도(제안만 했고 실행하지 않았습니다)')] : []), ...(input.unknown ?? []).map((text) => li(text))]
  const limitSec = `<section class="sec" aria-labelledby="s9"><div class="h"><h2 id="s9"><span class="no">06</span>한계와 확인하지 못한 것</h2></div>
    <div class="two"><div><h3>한계</h3><ul>${limits.map((text) => li(text, true)).join('')}${(input.limits ?? []).map((text) => li(text)).join('')}${(input.estimates ?? []).map((text) => `<li><span class="chip warn">추정</span> ${clean(text)}</li>`).join('')}</ul></div>
    <div><h3>확인하지 못한 것</h3><ul>${unknown.join('')}</ul></div></div></section>`

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SQL 튜닝 최종 결과서 — ${clean(input.target)}</title>
<style>${STYLE}</style>
</head>
<body>
<article aria-label="SQL 튜닝 최종 결과서 — ${clean(input.target)}">${head}${top}${diff}${planSec}${cmp}${indexSec()}${rulesSec()}${limitSec}
<footer class="foot"><span>AI 는 DB 와 프로젝트 소스를 바꾸지 않았습니다. 조회만 했습니다.</span><span>비밀번호 · 접속 정보와 데이터 행은 이 문서에 들어 있지 않습니다. 인쇄하면 PDF 결과서입니다.</span></footer></article>
</body>
</html>
`
}

// ── 파일 쓰기 ─────────────────────────────────────────────────────────────────

const inside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** 결과서 폴더에 같이 쓰는 작은 요약(meta.json) — 패널의 튜닝 이력 목록이 이것만 읽는다. 비밀 · 접속 정보 · 데이터 행 없음(결과서와 같은 scrub) */
export interface ReportMeta {
  v: 1
  id: string
  at: string
  target: string
  kind?: string
  project?: string
  db: 'oracle'
  connection?: string
  verdict: Verdict
  cost?: { before: number; after: number }
  /** 바인드 묶음들의 중앙값 — 패널의 튜닝 이력 줄. 옛 결과서에는 없다 */
  metrics?: Metrics
  compare: { sets: number; same: number; partial: number }
  /** 결론 한 문장 — 패널 목록의 보류 이유 줄. 0.16 까지의 meta 는 대신 cause{title,text} 를 가진다(패널이 둘 다 읽는다) */
  conclusion: string
  causes?: string[]
  index_proposed: boolean
  file: 'index.html'
}

const cut = (text: string, max: number): string => ([...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text)

export function buildMeta(input: ReportInput, id: string, at: Date, hide: string[]): ReportMeta {
  const clean = (text: string, max: number): string => cut(scrub(text, hide), max)
  return {
    v: 1,
    id,
    at: at.toISOString(),
    target: clean(input.target, 200),
    ...(input.kind && { kind: clean(input.kind, 60) }),
    ...(input.project && { project: clean(input.project, 120) }),
    db: input.db,
    ...(input.connection && { connection: clean(input.connection, 60) }),
    verdict: input.verdict,
    ...(input.cost && { cost: input.cost }),
    metrics: compareMetrics(input.compare),
    compare: { sets: input.compare.length, same: input.compare.filter(same).length, partial: input.compare.filter((set) => set.partial === true).length },
    conclusion: clean(input.conclusion, 160),
    ...(input.causes?.length && { causes: input.causes.map((text) => clean(text, 160)) }),
    index_proposed: input.index !== undefined,
    file: 'index.html',
  }
}

/** REPORT_DIR 을 마디마다 만든다 — 만들기 전에 마디가 링크이거나 폴더가 아니면 거절한다(링크를 따라 프로젝트 밖에 폴더를 만들지 않게) */
async function reportBase(root: string): Promise<string> {
  let dir = root
  for (const part of REPORT_DIR.split('/')) {
    dir = path.join(dir, part)
    const info = await lstat(dir).catch(() => undefined)
    if (!info) await mkdir(dir).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
    else if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`${REPORT_DIR} is a link or not a folder — refusing to write there.`)
  }
  if ((await realpath(dir)) !== dir) throw new Error(`${REPORT_DIR} resolves outside the project folder — refusing to write there.`)
  return dir
}

/** 옛 자리(OLD_REPORT_DIR)의 <시각> 폴더를 REPORT_DIR 로 옮긴다 — 링크 · 이름이 겹치는 것은 두고, 비면 옛 폴더를 지운다. 실패해도 새 결과서 쓰기는 막지 않는다 */
async function moveOldReports(root: string, base: string): Promise<void> {
  const old = path.join(root, OLD_REPORT_DIR)
  const info = await lstat(old).catch(() => undefined)
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return
  for (const name of await readdir(old)) {
    if (!/^\d{8}-\d{6}(-\d+)?$/.test(name)) continue
    const from = path.join(old, name)
    const entry = await lstat(from)
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    const to = path.join(base, name)
    if (await lstat(to).catch(() => undefined)) continue
    await rename(from, to)
  }
  await rm(path.join(old, '.gitignore-asked'), { force: true })
  await rmdir(old).catch(() => undefined)
}

/** 프로젝트 폴더 아래 REPORT_DIR/<시각>/index.html 로 쓰고 프로젝트 기준 경로를 돌려준다 */
/** 프로젝트 폴더 아래 REPORT_DIR/<시각>/index.html 로 쓰고 프로젝트 기준 경로를 돌려준다 */
export async function writeReport(cwd: string, html: string, now: Date, meta?: (id: string) => ReportMeta): Promise<string> {
  const root = await realpath(cwd)
  const base = await reportBase(root)
  await moveOldReports(root, base).catch(() => undefined)
  for (let attempt = 0; attempt < 100; attempt++) {
    const dir = path.join(base, attempt ? `${stamp(now)}-${attempt + 1}` : stamp(now))
    try {
      await mkdir(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    const file = path.join(dir, 'index.html')
    if (!inside(root, await realpath(dir))) throw new Error('The report folder resolves outside the project folder.')
    await writeFile(file, html, 'utf8')
    if (meta) await writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(meta(path.basename(dir)), null, 1)}\n`, 'utf8')
    return path.relative(root, file).split(path.sep).join('/')
  }
  throw new Error('Could not pick a free report folder name.')
}

/** 결과서 폴더 이름(<날짜>-<시각>[-n]) — 삭제는 이 모양의 폴더만 지운다 */
export const REPORT_ID = /^\d{8}-\d{6}(-\d+)?$/

/** 결과서 하나(폴더째)를 지운다 — 패널의 [삭제]. 실패는 `코드: 설명` 글로 던진다(bad-id · not-found · unsafe).
 *  이름이 REPORT_ID 모양이어야 하고, 링크를 따라 프로젝트 밖으로 나가면 지우지 않는다. 다른 결과서 · .gitignore-asked 는 건드리지 않는다 */
export async function removeReport(cwd: string, id: string): Promise<string[]> {
  if (typeof id !== 'string' || !REPORT_ID.test(id)) throw new Error('bad-id: the report id must look like 20261110-090333.')
  const root = await realpath(cwd)
  const base = path.join(root, REPORT_DIR)
  let baseReal: string
  try {
    baseReal = await realpath(base)
  } catch {
    throw new Error(`not-found: there is no ${REPORT_DIR} folder.`)
  }
  if (baseReal !== base) throw new Error(`unsafe: ${REPORT_DIR} resolves outside the project folder.`)
  const dir = path.join(baseReal, id)
  let info
  try {
    info = await lstat(dir)
  } catch {
    throw new Error(`not-found: report ${id} does not exist.`)
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`unsafe: ${id} is not a plain report folder.`)
  const names = await readdir(dir)
  await rm(dir, { recursive: true })
  return names
}

/** 결과서 폴더가 .gitignore 에 없고 처음이면 제안 글 — 플러그인은 .gitignore 를 고치지 않는다 (ui-test 와 같은 방식). 물어 본 표시는 폴더 안 .gitignore-asked */
export async function gitignoreHint(cwd: string): Promise<string | undefined> {
  const root = await realpath(cwd)
  const ignore = await readFile(path.join(root, '.gitignore'), 'utf8').catch(() => '')
  if (ignore.split(/\r?\n/).some((line) => line.trim().replace(/^\//, '').replace(/\/?$/, '/') === `${REPORT_DIR}/`)) return undefined
  const marker = path.join(root, REPORT_DIR, '.gitignore-asked')
  if (await readFile(marker, 'utf8').then(() => true, () => false)) return undefined
  await writeFile(marker, 'asked\n', 'utf8').catch(() => undefined)
  return `${REPORT_DIR}/`
}
