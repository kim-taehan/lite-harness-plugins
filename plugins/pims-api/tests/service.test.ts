// pims API 시험 서비스 — 앱 없이 SDK 가짜 host(sdk/litecode-service-testing.mjs)로 본다.
// auth: 'sso' 로 앱이 토큰을 붙이는 것 · 실제 pims 응답은 앱(개발 모드)에서 확인한다 — 가짜 host 는 넘긴 값만 본다.
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { build } from 'esbuild'
import { createFakeHost } from '../../../sdk/litecode-service-testing.mjs'

const here = path.resolve(import.meta.dirname, '..')
let bundle: (host: unknown) => never
beforeAll(async () => {
  const out = await build({ entryPoints: [path.join(here, 'service/index.mjs')], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' })
  bundle = (await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0]!.text).toString('base64'))).default
})

type Fetch = (params: Record<string, unknown>) => unknown
function start(fetch: Fetch) {
  const fake = createFakeHost({ id: 'pims-api', scope: 'app', calls: { 'network.fetch': fetch } })
  fake.mount(bundle)
  return fake
}
const failWith = (code: string) => () => { throw Object.assign(new Error(code), { code }) }

describe('pims-api 서비스', () => {
  it('패널이 부를 메서드는 get · reauth · status', () => {
    expect(start(() => ({})).names().sort()).toEqual(['get', 'reauth', 'status'])
  })

  it('pims 주소에 auth: sso 로 GET 하고 JSON 본문을 돌려준다', async () => {
    const seen: Record<string, unknown>[] = []
    const fake = start((params) => { seen.push(params); return { status: 200, headers: { 'content-type': 'application/json' }, body: '{"code":200,"data":{"userId":"u1"}}' } })
    expect(await fake.call('get', { path: '/api/common/users/info' })).toMatchObject({ ok: true, status: 200, ms: expect.any(Number), body: { code: 200, data: { userId: 'u1' } } })
    expect(seen).toEqual([{ url: 'https://npims-dev.skax.co.kr/api/common/users/info', auth: 'sso', method: 'GET', headers: { 'accept-language': 'ko' } }])
  })

  it('POST 는 JSON 본문과 content-type 을 붙여 보낸다', async () => {
    const seen: Record<string, unknown>[] = []
    const fake = start((params) => { seen.push(params); return { status: 200, body: '{}' } })
    await fake.call('get', { path: '/api/x', method: 'POST', body: '{"a":1}' })
    expect(seen).toEqual([{ url: 'https://npims-dev.skax.co.kr/api/x', auth: 'sso', method: 'POST', body: '{"a":1}', headers: { 'accept-language': 'ko', 'content-type': 'application/json' } }])
  })

  it('POST 본문이 비면 본문 없이 보낸다', async () => {
    const seen: Record<string, unknown>[] = []
    await start((params) => { seen.push(params); return { status: 200, body: '' } }).call('get', { path: '/api/x', method: 'POST', body: '  ' })
    expect(seen).toEqual([{ url: 'https://npims-dev.skax.co.kr/api/x', auth: 'sso', method: 'POST', headers: { 'accept-language': 'ko' } }])
  })

  it.each([
    ['틀린 JSON', { method: 'POST', body: '{a:1' }],
    ['모르는 메서드', { method: 'PUT' }],
  ])('%s 는 보내지 않고 거절한다', async (_name, extra) => {
    const seen: unknown[] = []
    const result = await start((params) => { seen.push(params); return { status: 200, body: '' } }).call('get', { path: '/api/x', ...extra })
    expect(result).toMatchObject({ ok: false })
    expect(seen).toEqual([])
  })

  it('JSON 이 아닌 본문과 실패 상태도 그대로 보인다', async () => {
    const fake = start(() => ({ status: 500, body: 'oops' }))
    expect(await fake.call('get', { path: '/x' })).toMatchObject({ ok: true, status: 500, body: 'oops' })
  })

  it.each(['sso-not-logged-in', 'sso-reauth-required', 'sso-unavailable'])('앱 오류 %s 를 안내 문구로 바꾼다', async (code) => {
    const result = await start(failWith(code)).call('get', { path: '/x' })
    expect(result).toMatchObject({ ok: false, code })
    expect((result as { message: string }).message).not.toContain(code)
  })

  it('모르는 오류는 코드를 그대로 보인다', async () => {
    expect(await start(failWith('io-failed')).call('get', { path: '/x' })).toMatchObject({ ok: false, message: expect.stringContaining('io-failed') })
  })

  it.each([undefined, '', 'api/x', '//evil.example/x', 3])('경로 %s 는 부르지 않고 거절한다', async (bad) => {
    const seen: unknown[] = []
    const result = await start((params) => { seen.push(params); return { status: 200, body: '' } }).call('get', { path: bad })
    expect(result).toMatchObject({ ok: false })
    expect(seen).toEqual([])
  })
})
