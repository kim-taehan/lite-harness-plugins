import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildMeta, compareMetrics, judgeGain, pct, removeReport, diffLines, hiddenValues, maskBinds, maskLabel, median, parseReport, renderReport, scrub, writeReport } from '../server/report.ts'
import type { ReportInput } from '../server/report.ts'
import { createTools } from '../server/tools.ts'
import type { Adapter } from '../server/types.ts'
import { hold, win } from './report.fixtures.ts'

// 튜닝 결과서 — 렌더러(두 시나리오 · 이스케이프 · 비밀 지우기 · 바인드 가리기) · 파일 쓰기(폴더 밖 거절) · report 도구(임시 폴더, 가짜 어댑터)

const at = new Date(2026, 10, 9, 14, 32, 5)
const render = (input: ReportInput, hide: string[] = []): string => renderReport(input, { at, hide })
const dirs: string[] = []
const temp = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sql-report-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('결과서 렌더러', () => {
  it('개선 성공 — 판정 · 비용 · 결과 일치 · 인덱스 제안 · 표준 근거가 들어간다', () => {
    const html = render(win)
    expect(html).toContain('개선 성공')
    expect(html).toContain('결과 동일 확인')
    expect(html).toContain('4,210')
    expect(html).toContain('91% 줄어듦')
    expect(html).toContain('3 / 3')
    expect(html).toContain('제안만 · 실행하지 않음')
    expect(html).toContain('확인 못 함') // 예상 효과 — 수치를 지어내지 않는다
    expect(html).toContain('SQL-03')
    expect(html).toContain('2026-11-09 14:32')
    expect(html).toContain('<mark class="d">')
    expect(html).toContain('데이터 행은 이 결과서에 담지 않습니다')
    expect(html).not.toMatch(/<script|https?:\/\/|<link|<img/)
    expect(html).toContain('prefers-color-scheme:dark')
    expect(html).toContain('@media print')
  })

  it('buffers 가 있으면 첫 칸은 읽은 블록(중앙값), 표에도 블록 — 없으면 시간 칸 그대로', () => {
    const withBlocks = { ...win, compare: win.compare.map((set, at) => ({ ...set, original: { ...set.original, buffers: [33551, 40000, 30000][at]! }, candidate: { ...set.candidate, buffers: [6, 9, 3][at]! } })) }
    const parsed = parseReport(JSON.parse(JSON.stringify(withBlocks)) as Record<string, unknown>)
    expect(parsed.ok && parsed.input.compare[0]!.original.buffers).toBe(33551)
    const html = render(withBlocks)
    // 요약 칸의 읽은 블록은 실측 시간과 같은 대표 세트(원래가 가장 느린 바인드 2)의 값
    expect(html).toContain('<dt>읽은 블록</dt><dd><span class="was">40,000</span> <span class="arrow">→</span> 9</dd>')
    expect(html).toContain('<small>33,551 블록</small>')
    expect(render(win)).not.toContain('<dt>읽은 블록</dt>')
  })

  it('적용 보류 — 판정 · 참고 표시 · 원인 · 인덱스 없음, 실패를 숨기지 않는다', () => {
    const html = render(hold)
    expect(html).toContain('적용 보류')
    expect(html).toContain('1개에서 행 수 · 체크섬이 다름')
    expect(html).toContain('1 / 2')
    expect(html).toContain('✕ 다름')
    expect(html).toContain('원래에만 있는 6행')
    expect(html).toContain('이번에는 제안이 없습니다')
    expect(html).toContain('적용했으나 결과가 달라짐')
    expect(html).not.toContain('개선 성공')
  })

  it('표준이 없으면 "표준 판정 없음" 으로 그린다', () => {
    const { standard: _s, rules: _r, ...rest } = win
    expect(render(rest as ReportInput)).toContain('표준 판정 없음')
    expect(render(rest as ReportInput)).not.toContain('SQL-03')
  })

  it('인덱스 효과를 확인했다고 한 때만 "확인함"', () => {
    const html = render({ ...win, index: { ...win.index!, effect_verified: true, effect_note: '개발 DB 에 만들어 explain 비용 380 → 90' } })
    expect(html).toContain('확인함')
    expect(html).toContain('비용 380 → 90')
  })

  it('모든 글을 HTML 이스케이프한다 — 스크립트가 든 SQL · 이름 · 설명', () => {
    const evil = '<script>alert(1)</script>'
    const html = render({ ...win, target: `T ${evil}`, original_sql: `SELECT '${evil}' FROM t`, candidate_sql: `SELECT "${evil}" FROM t`, diff_note: evil, conclusion: evil, causes: [evil], tried: [{ step: 'structure', result: 'not_applicable', note: evil }], next: [evil], plan_full: { before: evil, after: evil }, project: evil, rules: [{ id: 'X', text: evil, status: 'applied' }], compare: [{ ...win.compare[0]!, label: evil }] })
    expect(html).not.toContain('<script')
    expect(html).not.toContain(evil)
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('비밀번호 · 접속 주소 · 호스트 · 계정은 어느 칸에 들어 있어도 지운다', () => {
    const url = 'oracle://tuner:S3cret%21pw@db.corp.example:1521/FREEPDB1'
    const hide = hiddenValues(url, 'SHOP')
    const leak = 'oracle://tuner:S3cret!pw@db.corp.example:1521/FREEPDB1'
    const html = render(
      { ...win, source: { file: `a/${leak}.xml` }, diff_note: 'user tuner on db.corp.example with S3cret!pw', original_sql: `SELECT 1 FROM dual -- ${leak}`, plan_full: { before: 'ORA-12541 db.corp.example:1521', after: 'jdbc:oracle:thin:@db.corp.example:1521/FREEPDB1' }, unknown: ['tuner 계정으로 접속'] },
      hide,
    )
    for (const secret of ['S3cret', 'db.corp.example', 'tuner', 'oracle://', 'jdbc:']) expect(html).not.toContain(secret)
    expect(html).toContain('‹숨김›')
  })

  it('계정이 스키마와 같으면(객체 소유자 이름) 지우지 않는다', () => {
    expect(hiddenValues('oracle://shop:pw1234@h.example/XE', 'SHOP')).toEqual(['pw1234', 'h.example'])
    expect(hiddenValues('oracle://shop:pw1234@h.example/XE')).toContain('shop')
  })

  it('바인드 묶음 이름(compare 가 실제 값을 넣어 준다)에서도 문자열 값은 가린다 — 짧은 값은 따옴표로 감싼 것만', () => {
    expect(maskLabel('{"d":"2026-10-15"}', { d: '2026-10-15' })).toBe('{"d":"‹문자열 10자›"}')
    expect(maskLabel('email=kim@example.com status=Y', { email: 'kim@example.com', status: 'Y' })).toBe('email=‹문자열 15자› status=Y')
    expect(maskLabel('{"s":"Y","note":"YES"}', { s: 'Y', note: 'YES' })).toBe('{"s":"‹문자열 1자›","note":"‹문자열 3자›"}')
    expect(maskLabel('최근 7일 · 결제 완료', { days: 7 })).toBe('최근 7일 · 결제 완료')
    const html = render({ ...win, compare: [{ ...win.compare[0]!, label: '{"email":"kim@example.com"}', binds: { email: 'kim@example.com' } }] })
    expect(html).not.toContain('kim@example.com')
  })

  it('removeReport — 그 결과서 폴더만 지우고(meta.json 포함), 다른 결과서 · 점 파일은 남긴다', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sqlt-del-'))
    dirs.push(dir)
    const a = await writeReport(dir, '<html>a</html>', new Date(2026, 10, 9, 14, 32, 5), (id) => buildMeta(win, id, at, []))
    const b = await writeReport(dir, '<html>b</html>', new Date(2026, 10, 10, 9, 3, 33), (id) => buildMeta(win, id, at, []))
    writeFileSync(path.join(dir, '.litecode/plugins/sql-tuning/reports', '.gitignore-asked'), '')
    const idA = path.basename(path.dirname(a))
    expect(await removeReport(dir, idA)).toEqual(expect.arrayContaining(['index.html', 'meta.json']))
    expect(readdirSync(path.join(dir, '.litecode/plugins/sql-tuning/reports')).sort()).toEqual(['.gitignore-asked', path.basename(path.dirname(b))].sort())
  })

  it('removeReport — 모양이 틀린 이름 · 없는 결과서 · 링크는 거절하고 아무것도 지우지 않는다', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sqlt-del-'))
    dirs.push(dir)
    const file = await writeReport(dir, '<html></html>', at, (id) => buildMeta(win, id, at, []))
    const id = path.basename(path.dirname(file))
    for (const bad of ['..', '../x', '20261110', `${id}/..`, '.gitignore-asked', '']) await expect(removeReport(dir, bad)).rejects.toThrow(/^bad-id/)
    await expect(removeReport(dir, '20200101-000000')).rejects.toThrow(/^not-found/)
    const outside = mkdtempSync(path.join(tmpdir(), 'sqlt-out-'))
    dirs.push(outside)
    writeFileSync(path.join(outside, 'keep.txt'), 'x')
    symlinkSync(outside, path.join(dir, '.litecode/plugins/sql-tuning/reports', '20261111-111111'))
    await expect(removeReport(dir, '20261111-111111')).rejects.toThrow(/^unsafe/)
    expect(readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('x')
    expect(readdirSync(path.join(dir, '.litecode/plugins/sql-tuning/reports'))).toContain(id)
    await expect(removeReport(path.join(dir, 'nothing-here'), id)).rejects.toThrow()
  })

  it('delete_report 도구 — 지우고 알린다, 틀린 이름은 오류 글로 돌려준다', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sqlt-del-'))
    dirs.push(dir)
    const adapter = { async query() { throw new Error('no') } } as unknown as Adapter
    const tools = createTools(async () => adapter, { rowLimit: 5, timeoutMs: 1000, report: { cwd: dir, now: () => at } } as never)
    const made = await tools.find((tool) => tool.name === 'report')!.run({ ...win })
    const id = /reports\/([^/\s]+)\//.exec(made.text)![1]!
    const del = tools.find((tool) => tool.name === 'delete_report')!
    const ok = await del.run({ id })
    expect(ok.isError).toBeUndefined()
    expect(ok.text).toContain(`Deleted report ${id}`)
    expect(readdirSync(path.join(dir, '.litecode/plugins/sql-tuning/reports')).filter((name) => /^\d/.test(name))).toEqual([])
    expect((await del.run({ id })).isError).toBe(true)
    expect((await del.run({ id: '../x' })).text).toMatch(/^bad-id/)
  })

  it('meta.json — 결과서 옆에 목록용 요약(판정 · 비용 · 비교 요약)만 쓰고 비밀 · 접속 정보 · 데이터 행은 넣지 않는다', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sqlt-meta-'))
    dirs.push(dir)
    const file = await writeReport(dir, '<html></html>', at, (id) => buildMeta({ ...hold, project: 'shop (pw1234)' }, id, at, ['pw1234']))
    const metaFile = path.join(dir, path.dirname(file), 'meta.json')
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
    expect(meta).toMatchObject({ v: 1, verdict: 'hold', file: 'index.html', db: hold.db, index_proposed: false })
    expect(meta.id).toBe(path.basename(path.dirname(file)))
    expect(meta.compare.sets).toBe(hold.compare.length)
    expect(meta.compare.same).toBeLessThan(meta.compare.sets)
    expect(meta.conclusion).toBe(hold.conclusion)
    expect(meta.causes).toEqual(hold.causes)
    expect(meta.cause).toBeUndefined()
    const raw = readFileSync(metaFile, 'utf8')
    expect(raw).not.toContain('pw1234')
    expect(raw).not.toContain('original_sql')
    const ok = buildMeta(win, 'x', at, [])
    expect(ok).toMatchObject({ verdict: 'ok', index_proposed: true, cost: win.cost })
    expect(ok.causes).toBeUndefined()
  })

  it('맨 위는 결론 · 원인 · 시도한 것 · 다음에 할 일, 그 아래 상세 — `이름` 은 코드 모양, 나머지는 이스케이프', () => {
    const html = render({ ...hold, next: ['`commentNo` 가 문자열로 넘어오는지 확인하세요. <b>x</b>'] })
    const order = ['class="sum"', 'id="b-why"', 'id="b-try"', 'id="b-next"', 'class="detail-hd"', 'id="s3"', 'id="s4"', 'id="s5"']
    const at = order.map((mark) => html.indexOf(mark))
    expect(at.every((value) => value > 0)).toBe(true)
    expect([...at].sort((x, y) => x - y)).toEqual(at)
    expect(html).toContain('고친 SQL 이 결과를 바꿔서 적용하지 않습니다.')
    expect(html).toContain('<code>commentNo</code>')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(html).toContain('<b>구조</b><span class="chip tint">제안</span>')
    expect(html).toContain('<b>SQL 고쳐 쓰기</b><span class="chip off">효과 없음</span>')
    expect(html).not.toContain('class="cause"') // 결과 동일 아래의 원인 상자(위와 중복)와 구조 "제안"을 오류처럼 그리던 상자는 없다
    expect(html).not.toContain('분리 · 구조 검토</h2>')
    expect(html).toContain('<span class="no">01</span>고쳐 쓴 SQL')
    expect(html).toContain('<span class="no">06</span>한계와 확인하지 못한 것')
  })

  it('시도한 것은 단계 순서(① ~ ④)로, 원인 · 다음에 할 일이 없으면 그 칸을 그리지 않는다', () => {
    const html = render({ ...win, tried: [...win.tried].reverse(), next: undefined })
    expect(html.indexOf('<b>SQL 고쳐 쓰기</b>')).toBeLessThan(html.indexOf('<b>인덱스</b>'))
    expect(html.indexOf('<b>인덱스</b>')).toBeLessThan(html.indexOf('<b>구조</b>'))
    expect(html).not.toContain('id="b-why"')
    expect(html).not.toContain('id="b-next"')
  })

  it('실측 시간은 compare 표의 한 줄 — 행 수 상한에 걸리지 않은 세트 중 원래가 가장 느린 것', () => {
    const html = render(win)
    expect(html).toContain('<span class="was">1,842</span> <span class="arrow">→</span> 96 <small>ms</small>')
    expect(html).toContain('바인드 2 기준 · 95% 빨라짐')
    const capped = render({ ...win, compare: [{ ...win.compare[1]!, partial: true }, win.compare[0]!] })
    expect(capped).toContain('바인드 2 기준')
    const flat = render({ ...win, compare: [{ ...win.compare[0]!, original: { ...win.compare[0]!.original, ms: 570 }, candidate: { ...win.compare[0]!.candidate, ms: 551 } }] })
    expect(flat).toContain('차이 없음(5% 안)')
    const slower = render({ ...win, compare: [{ ...win.compare[0]!, original: { ...win.compare[0]!.original, ms: 100 }, candidate: { ...win.compare[0]!.candidate, ms: 150 } }] })
    expect(slower).toContain('50% 느려짐')
  })

  it('비용 · 실행계획 색 — 늘면 "오히려 늘어남" 과 주의색, 초록은 실제로 좋아졌을 때만', () => {
    const worse = render({ ...hold, cost: { before: 5520, after: 5686 }, plan: win.plan })
    expect(worse).toContain('<span class="up">5,686</span>')
    expect(worse).toContain('오히려 늘어남')
    expect(worse).toContain('class="plan flat worse"')
    expect(render({ ...hold, cost: { before: 100, after: 100 }, plan: win.plan })).toContain('class="plan flat"')
    expect(render(win)).toContain('class="plan "')
    expect(worse).toContain('details.full .pair{margin-top:8px;grid-template-columns:minmax(0,1fr)')
  })

  it('요약 칸 — 80자를 넘거나 줄바꿈 · 마크다운이 있으면 칸 이름과 이유를 한꺼번에 알려 되돌린다', () => {
    const long = '가'.repeat(81)
    const bad = parseReport({ ...win, conclusion: long, causes: ['**데이터** 문제'], next: ['한 줄\n두 줄', '- 목록'], tried: [{ step: 'structure', result: 'proposed', note: '[링크](http://x)' }] })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.error).toContain('conclusion has 81 characters (at most 80)')
      expect(bad.error).toContain('causes[0] has markdown')
      expect(bad.error).toContain('next[0] has a line break')
      expect(bad.error).toContain('next[1] has markdown')
      expect(bad.error).toContain('tried[0].note has markdown')
      expect(bad.error).toContain('one thing per line')
    }
    expect(parseReport({ ...win, conclusion: '가'.repeat(80) }).ok).toBe(true)
    expect(parseReport({ ...win, causes: ['a', 'b', 'c', 'd'] })).toMatchObject({ ok: false, error: expect.stringContaining('causes has 4 lines (at most 3)') })
  })

  it('시도한 것 — 구조 단계는 늘 있어야 하고, 같은 단계는 한 번만', () => {
    expect(parseReport({ ...win, tried: [{ step: 'rewrite', result: 'improved', note: '빨라짐' }] })).toMatchObject({ ok: false, error: expect.stringContaining('tried must include the structure step') })
    const twice = [{ step: 'structure', result: 'proposed', note: 'a' }, { step: 'structure', result: 'not_applicable', note: 'b' }]
    expect(parseReport({ ...win, tried: twice })).toMatchObject({ ok: false, error: expect.stringContaining('tried has structure twice') })
    expect(parseReport({ ...win, tried: [{ step: 'other', result: 'x', note: 'a' }] })).toMatchObject({ ok: false, error: expect.stringContaining('tried[0].step must be one of') })
  })

  it('바인드 값 — 문자열은 길이만, 숫자 · 불리언 · NULL 은 그대로', () => {
    expect(maskBinds({ days: 7, email: 'kim@example.com', ok: true, n: null })).toBe('days=7 email=‹문자열 15자› ok=true n=NULL')
    expect(maskBinds([30, '홍길동'])).toBe('#1=30 #2=‹문자열 3자›')
    const html = render({ ...win, compare: [{ ...win.compare[0]!, binds: { email: 'kim@example.com' } }] })
    expect(html).toContain('email=‹문자열 15자›')
    expect(html).not.toContain('kim@example.com')
    expect(html).not.toContain('PAID')
  })

  it('scrub — 짧은 값 · 낱말 일부는 건드리지 않는다', () => {
    expect(scrub('host.example.com / myhost.example.com', ['host.example.com'])).toBe('‹숨김› / myhost.example.com')
  })

  it('SQL 줄 비교 — 바뀐 줄 · 더한 줄 · 같은 줄', () => {
    const rows = diffLines('a\nb\nc', 'a\nB\nc\nd')
    expect(rows.map((row) => row.kind)).toEqual(['same', 'chg', 'same', 'add'])
    expect(diffLines('x', 'x').every((row) => row.kind === 'same')).toBe(true)
  })

  it('SQL 이 200KB 를 넘으면 잘라서 알린다', () => {
    const parsed = parseReport({ ...win, original_sql: 'SELECT 1 FROM t\n'.repeat(20_000) })
    expect(parsed.ok && parsed.notices.join(' ')).toContain('original_sql was cut')
  })
})

describe('입력 검사', () => {
  it('필수 칸이 빠지면 빠진 것을 한꺼번에 알려 준다', () => {
    const parsed = parseReport({ target: 'X' })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) for (const name of ['verdict is required', 'db is required', 'original_sql is required', 'candidate_sql is required', 'compare is required']) expect(parsed.error).toContain(name)
  })

  it('compare 안쪽 칸 이름까지 짚는다', () => {
    const parsed = parseReport({ ...win, compare: [{ label: 'a', original: { rows: 1, ms: 2 }, candidate: { rows: 1, checksum: 'x', ms: 2 } }] })
    expect(!parsed.ok && parsed.error).toContain('compare[0].original.checksum is required')
  })

  it("verdict 'ok' 인데 결과가 다르면 거절하고, hold 는 원인(causes)이 있어야 한다 · 결론은 늘 필수", () => {
    expect(parseReport({ ...hold, verdict: 'ok' })).toMatchObject({ ok: false, error: expect.stringContaining("use 'hold'") })
    expect(parseReport({ ...hold, causes: undefined })).toMatchObject({ ok: false, error: expect.stringContaining('causes is required') })
    expect(parseReport({ ...win, conclusion: undefined })).toMatchObject({ ok: false, error: expect.stringContaining('conclusion must be a non-empty string') })
  })

  it('조건 조합은 나빠짐이 있으면 ok 를 거절하고, compare 는 20세트까지 받는다', () => {
    const combos = [{ label: '전부', result: 'better' }, { label: '날짜만', result: 'worse', note: '느려짐' }]
    expect(parseReport({ ...win, combinations: combos })).toMatchObject({ ok: false, error: expect.stringContaining('a condition combination got worse') })
    expect(parseReport({ ...win, combinations: [{ label: '전부', result: 'bad' }] })).toMatchObject({ ok: false, error: expect.stringContaining('combinations[0].result') })
    const many = Array.from({ length: 18 }, () => win.compare[0])
    expect(parseReport({ ...win, compare: many }).ok).toBe(true)
  })

  it('조건 조합 표가 결과서에 들어간다', () => {
    const parsed = parseReport({ ...win, combinations: [{ label: '조건 전부', result: 'better' }, { label: '날짜만', result: 'same', note: '<b>그대로</b>' }] })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      const html = render(parsed.input)
      expect(html).toContain('조건 조합')
      expect(html).toContain('좋아짐')
      expect(html).toContain('&lt;b&gt;그대로&lt;/b&gt;')
    }
  })

  // 지난 실제 튜닝 두 건(2026-12-18 사용자 화면) — 둘 다 "성공" 이 아니었다
  const side = (ms: number, buffers: number, pga_kb: number) => ({ rows: 12, checksum: 'c', ms, buffers, disk: 0, pga_kb, temp_kb: 0 })
  const monthly = [{ label: 'a', original: side(111.9, 32331, 511), candidate: side(83.9, 33583, 4813) }]
  const countOnly = [{ label: 'a', original: side(63.6, 30036, 2662), candidate: side(63, 29488, 0) }]
  const clear = [{ label: 'a', original: side(1840, 152300, 43264), candidate: side(12, 410, 102) }]

  it('성공 기준 — 시간이나 블록이 20% 넘게(오차 밖으로) 줄고, 블록 · 디스크 · Temp · PGA 를 대가로 치르지 않아야 한다', () => {
    const metrics = (sets: { original: ReturnType<typeof side>; candidate: ReturnType<typeof side> }[]) => compareMetrics(sets.map((set) => ({ label: 'a', original: { ...set.original, pgaKb: set.original.pga_kb, tempKb: 0 }, candidate: { ...set.candidate, pgaKb: set.candidate.pga_kb, tempKb: 0 } })))
    expect(judgeGain(metrics(monthly))).toEqual({ gain: true, costs: ['more PGA (511 -> 4813 KB)'] })
    expect(judgeGain(metrics(countOnly))).toEqual({ gain: false, costs: [] })
    expect(judgeGain(metrics(clear))).toEqual({ gain: true, costs: [] })
    expect(judgeGain({ ms: { before: 20, after: 14 } }).gain).toBe(true) // 30% · 6ms
    expect(judgeGain({ ms: { before: 10, after: 6 } }).gain).toBe(false) // 40% 지만 4ms — 오차
    expect(judgeGain({ ms: { before: 100, after: 50 }, tempKb: { before: 0, after: 1024 } }).costs).toEqual(['temp spill (0 -> 1024 KB)'])
    expect(judgeGain({ ms: { before: 100, after: 50 }, buffers: { before: 1000, after: 1200 } }).costs).toEqual(['more buffers (1000 -> 1200)'])
    expect(judgeGain({ ms: { before: 100, after: 50 }, pgaKb: { before: 100, after: 900 } }).costs).toEqual([]) // 9배지만 1MB 안 — 작다
  })

  it("성공 기준에 못 미치면 ok 를 거절하고 keep 을 권한다 — 지난 두 건", () => {
    const base = { ...win, index: undefined }
    expect(parseReport({ ...base, compare: countOnly })).toMatchObject({ ok: false, error: expect.stringContaining('not clearly faster') })
    expect(parseReport({ ...base, compare: monthly })).toMatchObject({ ok: false, error: expect.stringContaining('more PGA (511 -> 4813 KB)') })
    expect(parseReport({ ...base, compare: monthly })).toMatchObject({ ok: false, error: expect.stringContaining("use 'keep'") })
    expect(parseReport({ ...base, compare: clear }).ok).toBe(true)
  })

  it('keep — 이유(causes)가 있어야 하고, 결과가 다르면 hold 로, 원래 SQL 의 인덱스 제안은 남긴다', () => {
    const keep = { ...win, verdict: 'keep', compare: countOnly, causes: ['시간 −0.9% · 블록 −1.8% — 오차 범위'] }
    expect(parseReport({ ...keep, causes: undefined })).toMatchObject({ ok: false, error: expect.stringContaining('causes is required') })
    expect(parseReport({ ...keep, compare: hold.compare })).toMatchObject({ ok: false, error: expect.stringContaining("use 'hold'") })
    const parsed = parseReport(keep)
    expect(parsed.ok && parsed.input.index).toEqual(win.index)
    expect(parsed.ok && parsed.input.causes).toEqual(['시간 −0.9% · 블록 −1.8% — 오차 범위'])
  })

  it('keep 결과서 — "원래 SQL 유지" 로 보이고 빨간 경고 상자 · 적용 보류가 없다', () => {
    const html = render({ ...win, verdict: 'keep', index: undefined, causes: ['바꿀 만큼 빨라지지 않음'] })
    expect(html).toContain('<span class="chip off">원래 SQL 유지</span>')
    expect(html).toContain('<li>바꿀 만큼 빨라지지 않음</li>')
    expect(html).not.toContain('적용 보류')
    expect(html).not.toContain('개선 성공')
    expect(html).not.toContain('고친 SQL 을 코드에 옮긴 뒤의 동작')
    expect(html).toContain('원래 SQL 을 그대로 두며, 인덱스 변경도 제안하지 않습니다')
    expect(render({ ...win, verdict: 'keep', causes: ['t'] })).toContain('원래 SQL 기준')
    expect(buildMeta({ ...win, verdict: 'keep', causes: ['t'] }, 'id', new Date(), [])).toMatchObject({ verdict: 'keep', causes: ['t'] })
  })

  it('hold 의 인덱스 제안은 for 가 있어야 하고, rewrite 면 빼고 original 이면 남긴다', () => {
    const missing = parseReport({ ...hold, index: win.index })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('index.for is required')
    const rewrite = parseReport({ ...hold, index: { ...win.index, for: 'rewrite' } })
    expect(rewrite.ok && rewrite.input.index).toBeUndefined()
    expect(rewrite.ok && rewrite.notices.join(' ')).toContain('index was left out')
    const original = parseReport({ ...hold, index: { ...win.index, for: 'original' } })
    expect(original.ok && original.input.index?.for).toBe('original')
    const html = original.ok ? render(original.input) : ''
    expect(html).toContain('원래 SQL 기준')
    expect(html).not.toContain('이번에는 제안이 없습니다')
  })

  it('ok 에 효과를 재지 않은 인덱스 제안은 빼고, 잰 것은 남긴다', () => {
    const unmeasured = parseReport({ ...win, index: { ...win.index, effect_verified: false } })
    expect(unmeasured.ok && unmeasured.input.index).toBeUndefined()
    expect(unmeasured.ok && unmeasured.notices.join(' ')).toContain('Stop at the rewrite')
    const measured = parseReport({ ...win, index: { ...win.index, effect_verified: true, effect_note: '개발 DB 에서 확인' } })
    expect(measured.ok && measured.input.index?.effect_verified).toBe(true)
  })

  it('설명 칸에 아랍 문자 · 한자 · 가나가 섞이면 거절하고, SQL 칸은 보지 않는다', () => {
    for (const text of ['조회가 تم 끝났습니다', '一起做 합니다', 'テスト 입니다']) {
      const bad = parseReport({ ...hold, causes: [text], diff_note: text })
      expect(bad.ok, text).toBe(false)
      if (!bad.ok) expect(bad.error).toContain('causes[0] has characters that are neither Korean nor English')
      if (!bad.ok) expect(bad.error).toContain('diff_note contains characters that are neither Korean nor English')
    }
    const sql = parseReport({ ...win, candidate_sql: `${win.candidate_sql} -- 中文 주석` })
    expect(sql.ok).toBe(true)
  })
})

describe('파일 쓰기', () => {
  it('옛 sql-tuning-reports/<시각>/ 을 새 자리로 옮기고, 비면 옛 폴더를 지운다', async () => {
    const cwd = temp()
    const old = path.join(cwd, 'sql-tuning-reports')
    for (const name of ['20261101-090000', '20261102-090000']) {
      mkdirSync(path.join(old, name), { recursive: true })
      writeFileSync(path.join(old, name, 'index.html'), name)
    }
    writeFileSync(path.join(old, '.gitignore-asked'), '')
    await writeReport(cwd, 'new', at)
    const base = path.join(cwd, '.litecode/plugins/sql-tuning/reports')
    expect(readdirSync(base).filter((name) => !name.startsWith('.')).sort()).toEqual(['20261101-090000', '20261102-090000', '20261109-143205'])
    expect(readFileSync(path.join(base, '20261101-090000', 'index.html'), 'utf8')).toBe('20261101-090000')
    expect(existsSync(old)).toBe(false)
  })

  it('옛 폴더에 이름이 겹치거나 모르는 것이 있으면 그것은 두고 옛 폴더도 남긴다', async () => {
    const cwd = temp()
    const old = path.join(cwd, 'sql-tuning-reports')
    mkdirSync(path.join(old, '20261101-090000'), { recursive: true })
    mkdirSync(path.join(cwd, '.litecode/plugins/sql-tuning/reports/20261101-090000'), { recursive: true })
    writeFileSync(path.join(old, 'memo.txt'), '내 메모')
    await writeReport(cwd, 'new', at)
    expect(readdirSync(old).sort()).toEqual(['20261101-090000', 'memo.txt'])
  })

  it('프로젝트 폴더 아래 .litecode/plugins/sql-tuning/reports/<시각>/index.html 로 쓰고 같은 초면 번호를 붙인다', async () => {
    const cwd = temp()
    expect(await writeReport(cwd, 'a', at)).toBe('.litecode/plugins/sql-tuning/reports/20261109-143205/index.html')
    expect(await writeReport(cwd, 'b', at)).toBe('.litecode/plugins/sql-tuning/reports/20261109-143205-2/index.html')
    expect(readFileSync(path.join(cwd, '.litecode/plugins/sql-tuning/reports/20261109-143205/index.html'), 'utf8')).toBe('a')
  })

  it('결과서 폴더가 프로젝트 밖을 가리키면(심볼릭 링크) 쓰지 않는다', async () => {
    const cwd = temp()
    const outside = temp()
    symlinkSync(outside, path.join(cwd, '.litecode'))
    await expect(writeReport(cwd, 'x', at)).rejects.toThrow('is a link')
    expect(readdirSync(outside)).toEqual([]) // 링크를 따라 바깥에 폴더를 만들지 않는다
  })
})

const fakeAdapter = (): Adapter => ({}) as Adapter
const reportTool = (cwd: string, extra: { databaseUrl?: string } = {}) => createTools(async () => fakeAdapter(), { rowLimit: 3, timeoutMs: 1000, report: { cwd, now: () => at, ...extra } }).find((tool) => tool.name === 'report')!

describe('report 도구', () => {
  it('파일을 쓰고 경로를 돌려준다 — DB 에는 닿지 않는다', async () => {
    const cwd = temp()
    const result = await reportTool(cwd).run(win as unknown as Record<string, unknown>)
    expect(result.isError).toBeUndefined()
    expect(result.text).toContain('Report written: .litecode/plugins/sql-tuning/reports/20261109-143205/index.html')
    expect(readFileSync(path.join(cwd, '.litecode/plugins/sql-tuning/reports/20261109-143205/index.html'), 'utf8')).toContain('SQL 튜닝 최종 결과서')
  })

  it('.gitignore 에 폴더가 없으면 제안만 한 번 하고 파일은 고치지 않는다', async () => {
    const cwd = temp()
    const tool = reportTool(cwd)
    const first = await tool.run(win as unknown as Record<string, unknown>)
    expect(first.text).toContain('not in .gitignore')
    expect(readdirSync(cwd)).not.toContain('.gitignore')
    expect((await tool.run(win as unknown as Record<string, unknown>)).text).not.toContain('not in .gitignore')
  })

  it('.gitignore 에 이미 있으면 제안하지 않는다', async () => {
    const cwd = temp()
    writeFileSync(path.join(cwd, '.gitignore'), 'node_modules/\n/.litecode/plugins/sql-tuning/reports/\n')
    expect((await reportTool(cwd).run(win as unknown as Record<string, unknown>)).text).not.toContain('.gitignore')
  })

  it('접속 주소의 비밀번호 · 호스트가 결과서 파일에 없다', async () => {
    const cwd = temp()
    await reportTool(cwd, { databaseUrl: 'oracle://dev_ro:Pw0rd-xyz@pg.internal.example:1521/shop' }).run({ ...win, source: { file: 'pg.internal.example/Pw0rd-xyz' } } as unknown as Record<string, unknown>)
    const html = readFileSync(path.join(cwd, '.litecode/plugins/sql-tuning/reports/20261109-143205/index.html'), 'utf8')
    for (const secret of ['Pw0rd-xyz', 'pg.internal.example', 'dev_ro']) expect(html).not.toContain(secret)
  })

  it('연결이 여럿이면 결과서 · meta.json 에 연결 이름만 적고, 모든 연결의 비밀번호 · 호스트 · 계정을 지운다', async () => {
    const cwd = temp()
    const tool = createTools(
      { names: ['계정계', '정보계'], adapter: async () => fakeAdapter() },
      { rowLimit: 3, timeoutMs: 1000, report: { cwd, now: () => at, databaseUrls: ['oracle://acct_ro:Aa-111@acct.internal:1521/A', 'oracle://info_ro:Bb-222@info.internal:1521/B'] } },
    ).find((candidate) => candidate.name === 'report')!
    expect((await tool.run(win as unknown as Record<string, unknown>)).text).toBe('Choose a connection: 계정계, 정보계.')
    await tool.run({ ...win, connection: '정보계', source: { file: 'info.internal/Bb-222/acct_ro' } } as unknown as Record<string, unknown>)
    const dir = path.join(cwd, '.litecode/plugins/sql-tuning/reports/20261109-143205')
    const html = readFileSync(path.join(dir, 'index.html'), 'utf8')
    expect(html).toContain('연결 정보계')
    for (const secret of ['Aa-111', 'Bb-222', 'acct.internal', 'info.internal', 'acct_ro', 'info_ro']) expect(html).not.toContain(secret)
    expect(JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'))).toMatchObject({ connection: '정보계' })
  })

  it('필수 필드가 빠지면 알아듣게 오류를 내고 파일을 만들지 않는다', async () => {
    const cwd = temp()
    const result = await reportTool(cwd).run({ verdict: 'ok', target: 'X' })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('report input is not valid')
    expect(result.text).toContain('original_sql is required')
    expect(readdirSync(cwd)).toEqual([])
  })
})

describe('측정값 (0.21.0 — 두 줄기 합침)', () => {
  const side = (ms: number, extra = {}) => ({ rows: 1, checksum: 's', ms, ...extra })

  it('변경 요지의 **굵게** · `코드` 는 태그로, 코드 안의 ** 와 이스케이프는 그대로', () => {
    const html = render({ ...hold, diff_note: 'OR 을 **세 갈래**로 · `a**b` · **<b>x</b>**' })
    expect(html).toContain('<strong>세 갈래</strong>')
    expect(html).toContain('<code>a**b</code>')
    expect(html).toContain('<strong>&lt;b&gt;x&lt;/b&gt;</strong>')
  })

  it('디스크 · PGA · Temp — 성능 향상 막대와 meta.json 에, 모든 묶음에 있을 때만', () => {
    const input: ReportInput = { ...win, compare: [{ label: 'x', original: side(1840, { buffers: 152300, disk: 14177, pgaKb: 43264, tempKb: 32768 }), candidate: side(12, { buffers: 410, disk: 0, pgaKb: 96, tempKb: 0 }) }] }
    const html = render(input)
    expect(html).not.toContain('nums more')
    expect(html).toContain('<div class="val">14,177 → <b>0</b>')
    expect(html).toContain('<div class="val">42.3MB → <b>96KB</b>')
    expect(html).toContain('<div class="val">32MB → <b>0</b>')
    expect(buildMeta(input, 'id', at, []).metrics).toEqual({ ms: { before: 1840, after: 12 }, buffers: { before: 152300, after: 410 }, disk: { before: 14177, after: 0 }, pgaKb: { before: 43264, after: 96 }, tempKb: { before: 32768, after: 0 } })
    expect(compareMetrics([...input.compare, { label: 'y', original: side(1), candidate: side(1) }])).toEqual({ ms: { before: 920.5, after: 6.5 } })
    expect(render(win)).not.toContain('<div class="lab">디스크 읽기')
  })

  it('보류 · 유지에서 늘어난 값은 주의색, 줄어든 값도 초록으로 칠하지 않는다', () => {
    const input: ReportInput = { ...hold, compare: [{ ...hold.compare[0]!, original: { ...hold.compare[0]!.original, buffers: 100, tempKb: 0 }, candidate: { ...hold.compare[0]!.candidate, buffers: 50, tempKb: 2048 } }] }
    const html = render(input)
    expect(html).toContain('<span class="">50% 줄어듦</span>')
    expect(html).toContain('<span class="warn">새로 생김</span>')
  })

  it('성능 향상 — 몇 배 · 몇분의 1 · 바뀐 읽는 방식, 0 → 0 은 한 줄, 바인드마다 같은 눈금', () => {
    const input: ReportInput = {
      ...win,
      cost: { before: 350, after: 4 },
      plan: [{ what: 'customers 읽는 방식', before: { op: 'TABLE ACCESS FULL SHOP.CUSTOMERS' }, after: { op: 'INDEX RANGE SCAN SHOP.CUSTOMERS_EMAIL_IDX' } }],
      compare: [
        { label: 'a', original: side(19.6, { buffers: 1252, disk: 0, pgaKb: 0, tempKb: 0 }), candidate: side(0.5, { buffers: 4, disk: 0, pgaKb: 0, tempKb: 0 }) },
        { label: 'b', original: side(19, { buffers: 1252, disk: 0, pgaKb: 0, tempKb: 0 }), candidate: side(0.8, { buffers: 4, disk: 0, pgaKb: 0, tempKb: 0 }) },
      ],
    }
    const html = render(input)
    expect(html).toContain('<b>39배 빠름</b><span>19.6 ms → 0.5 ms (바인드 1)</span>')
    expect(html).toContain('<b>313분의 1</b><span>읽은 데이터 약 9.8MB → 32KB')
    expect(html).toContain('<b class="txt">전체 스캔 → 인덱스</b>')
    expect(html).toContain('<div class="val">350 → <b>4</b><br><span class="ok">99% 줄어듦</span>')
    expect(html).toContain('<b>디스크 읽기 · PGA · Temp 모두 0 → 0</b>')
    expect(html).toContain('<span>0</span><span>5</span><span>10</span><span>15</span><span>20 ms</span>')
    expect(html).toContain('class="pf-bar pf-c0" style="width:98%"')
  })

  it('성능 향상 — 느려졌으면 주의색으로 사실대로, 바인드가 하나면 바인드 막대는 없다', () => {
    const input: ReportInput = { ...hold, compare: [{ label: 'x', original: side(10, { buffers: 100 }), candidate: side(30, { buffers: 400 }) }] }
    const html = render(input)
    expect(html).toContain('<b class="warn">3배 느려짐</b>')
    expect(html).toContain('<b class="warn">4배로 늘어남</b>')
    expect(html).not.toContain('class="pf-binds"')
  })

  it('줄어든 비율 — 남은 것이 있으면 100% 라고 쓰지 않는다', () => {
    expect([pct(152300, 410), pct(1000000, 1), pct(14177, 0), pct(200, 100), pct(0, 5)]).toEqual([99.7, 99.9, 100, 50, 0])
  })

  it('입력 검사 — disk · pga_kb · temp_kb 를 읽는다(0 도 값이다)', () => {
    const parsed = parseReport({ ...win, verdict: 'keep', causes: ['차이 없음'], compare: [{ label: 'x', original: { rows: 1, checksum: 's', ms: 1, disk: 5, pga_kb: 10, temp_kb: 0 }, candidate: { rows: 1, checksum: 's', ms: 1 } }] })
    expect(parsed.ok && parsed.input.compare[0]!.original).toEqual({ rows: 1, checksum: 's', ms: 1, disk: 5, pgaKb: 10, tempKb: 0 })
  })

  it('중앙값 — 짝수 개의 평균을 정수로 반올림하지 않는다(0.5ms 가 1 로 보이지 않게)', () => {
    expect(median([0.5, 0.6, 0.5, 0.4], 0.1)).toBe(0.5)
    expect(median([0.5, 0.6], 0.1)).toBe(0.6)
    expect(median([3, 4])).toBe(4)
    expect(median([7, 1, 5])).toBe(5)
  })
})
