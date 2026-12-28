// 패널 튜닝 이력의 계산(index.html 의 [이력 계산] 구간) — 화면에 그려지는 것은 앱에서 확인한다. 패널은 한 파일이라 그 구간만 떼어 실행한다
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const html = readFileSync(path.resolve(import.meta.dirname, '../index.html'), 'utf8')
const source = /\/\/ \[이력 계산\][^\n]*\n([\s\S]*?)\/\/ \[\/이력 계산\]/.exec(html)![1]!
type Metric = { before: number; after: number }
const { splitTarget, readMetrics, rate, kbText, sameness } = new Function(`${source}; return { splitTarget, readMetrics, rate, kbText, sameness }`)() as {
  splitTarget(target: string): { group: string; name: string; memo: string }
  readMetrics(metrics: unknown): Record<string, Metric> | undefined
  rate(metric: Metric, key: string, hold: boolean): [string, string]
  kbText(kb: number): string
  sameness(compare: unknown): { state: string; off: number }
}

describe('splitTarget — AI 가 쓴 긴 대상 글을 이름과 설명으로', () => {
  it.each([
    ['EgovArticle.selectArticleList (게시판 BBSMSTR_1, 글 25만 건 · Oracle 변형)', 'EgovArticle', 'selectArticleList', '게시판 BBSMSTR_1, 글 25만 건 · Oracle 변형'],
    ['EgovAdbk_SQL_altibase.xml :: selectAdressBookListCnt', 'EgovAdbk_SQL_altibase.xml', 'selectAdressBookListCnt', ''],
    ['com.shop.OrderMapper.selectOrders', 'com.shop.OrderMapper', 'selectOrders', ''],
    ['EgovArticle 게시판 계열 댓글수 쿼리 3건 (selectArticleDetailDefault 대표)', '', 'EgovArticle 게시판 계열 댓글수 쿼리 3건', 'selectArticleDetailDefault 대표'],
    ['OrderMapper.xml', '', 'OrderMapper.xml', ''],
    ['월별 주문 집계', '', '월별 주문 집계', ''],
  ])('%s', (target, group, name, memo) => expect(splitTarget(target)).toEqual({ group, name, memo }))
})

describe('지표', () => {
  it('rate — 늘고 줄어든 비율, 남은 것이 있으면 100% 라고 쓰지 않는다', () => {
    expect(rate({ before: 1840, after: 12 }, 'ms', false)).toEqual(['up', '−99.3%'])
    expect(rate({ before: 1000000, after: 1 }, 'buffers', false)).toEqual(['up', '−99.9%'])
    expect(rate({ before: 18432, after: 0 }, 'tempKb', false)).toEqual(['up', '−100%'])
    expect(rate({ before: 48, after: 131 }, 'ms', true)).toEqual(['down', '+173%'])
    expect(rate({ before: 0, after: 65536 }, 'tempKb', false)).toEqual(['down', '새로 생김'])
    expect(rate({ before: 5, after: 5 }, 'ms', false)).toEqual(['flat', '변화 없음'])
  })

  it('rate — 측정 오차 안의 차이와 보류한 튜닝의 줄어든 수치는 초록 · 빨강으로 보이지 않는다', () => {
    expect(rate({ before: 0.5, after: 0.6 }, 'ms', false)[0]).toBe('flat')
    expect(rate({ before: 40, after: 120 }, 'buffers', false)[0]).toBe('flat')
    expect(rate({ before: 2310, after: 640 }, 'ms', true)).toEqual(['flat', '−72.3%'])
  })

  it('readMetrics — 시간이 없으면 실측 없음, 숫자가 깨진 지표만 뺀다', () => {
    expect(readMetrics(undefined)).toBeUndefined()
    expect(readMetrics({ buffers: { before: 1, after: 1 } })).toBeUndefined()
    expect(readMetrics({ ms: { before: 2, after: 1 }, disk: { before: 0, after: 0 }, pgaKb: { before: '3', after: 1 } })).toEqual({ ms: { before: 2, after: 1 }, disk: { before: 0, after: 0 } })
  })

  it('kbText', () => expect([kbText(0), kbText(96), kbText(43264), kbText(2048000)]).toEqual(['0', '96KB', '42.3MB', '2,000MB']))

  it('sameness — 다른 묶음이 부분 비교뿐이면 다르다고 단정하지 않는다', () => {
    expect(sameness({ sets: 3, same: 3, partial: 0 }).state).toBe('same')
    expect(sameness({ sets: 3, same: 2, partial: 0 })).toMatchObject({ state: 'differs', off: 1 })
    expect(sameness({ sets: 3, same: 2, partial: 1 }).state).toBe('unsure')
    expect(sameness(undefined).state).toBe('same')
  })
})
