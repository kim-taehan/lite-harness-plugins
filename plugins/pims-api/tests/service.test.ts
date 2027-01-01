// pims API 시험 서비스 — 앱 없이 SDK 가짜 host(sdk/litecode-service-testing.mjs)로 본다.
// sso.token 으로 받은 토큰을 붙여 보내는 것까지 가짜 host 로 본다. 실제 pims 응답은 앱(개발 모드)에서 확인한다.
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
/** sso.token 은 받을 때마다 tok-1 · tok-2 … — fresh 로 받은 것을 시험이 본다 */
function start(fetch: Fetch, token: (params: unknown) => unknown = counter()) {
  const fake = createFakeHost({ id: 'pims-api', scope: 'app', calls: { 'network.fetch': fetch, 'sso.token': token } })
  fake.mount(bundle)
  return fake
}
const failWith = (code: string) => () => { throw Object.assign(new Error(code), { code }) }
function counter() {
  let n = 0
  return () => ({ token: `tok-${++n}`, expiresIn: 300 })
}

describe('pims-api 서비스', () => {
  it('패널이 부를 메서드는 get · reauth · status', () => {
    expect(start(() => ({})).names().sort()).toEqual(['get', 'reauth', 'status'])
  })

  it('pims 주소에 sso.token 토큰을 Bearer 로 붙여 GET 하고 JSON 본문을 돌려준다 — 토큰은 결과에 없다', async () => {
    const seen: Record<string, unknown>[] = []
    const fake = start((params) => { seen.push(params); return { status: 200, headers: { 'content-type': 'application/json' }, body: '{"code":200,"data":{"userId":"u1"}}' } })
    expect(await fake.call('get', { path: '/api/common/users/info' })).toMatchObject({ ok: true, status: 200, ms: expect.any(Number), body: { code: 200, data: { userId: 'u1' } } })
    expect(seen).toEqual([{ url: 'https://npims-dev.skax.co.kr/api/common/users/info', method: 'GET', headers: { 'accept-language': 'ko', authorization: 'Bearer tok-1' } }])
    expect(JSON.stringify(await fake.call('get', { path: '/x' }))).not.toContain('tok-')
  })

  it('pims 가 401 이면 fresh 로 토큰을 한 번 새로 받아 다시 보낸다 — 또 401 이면 그대로 보인다', async () => {
    const seen: Record<string, unknown>[] = []
    const asked: unknown[] = []
    const tokens = counter()
    const fake = start((params) => { seen.push(params); return { status: 401, body: '' } }, (params) => { asked.push(params); return tokens() })
    expect(await fake.call('get', { path: '/x' })).toMatchObject({ ok: true, status: 401 })
    expect(asked).toEqual([{ fresh: false }, { fresh: true }])
    expect(seen.map((entry) => (entry.headers as Record<string, string>).authorization)).toEqual(['Bearer tok-1', 'Bearer tok-2'])
  })

  it('POST 는 JSON 본문과 content-type 을 붙여 보낸다', async () => {
    const seen: Record<string, unknown>[] = []
    const fake = start((params) => { seen.push(params); return { status: 200, body: '{}' } })
    await fake.call('get', { path: '/api/x', method: 'POST', body: '{"a":1}' })
    expect(seen).toEqual([{ url: 'https://npims-dev.skax.co.kr/api/x', method: 'POST', body: '{"a":1}', headers: { 'accept-language': 'ko', 'content-type': 'application/json', authorization: 'Bearer tok-1' } }])
  })

  it('POST 본문이 비면 본문 없이 보낸다', async () => {
    const seen: Record<string, unknown>[] = []
    await start((params) => { seen.push(params); return { status: 200, body: '' } }).call('get', { path: '/api/x', method: 'POST', body: '  ' })
    expect(seen).toEqual([{ url: 'https://npims-dev.skax.co.kr/api/x', method: 'POST', headers: { 'accept-language': 'ko', authorization: 'Bearer tok-1' } }])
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

  it.each(['sso-not-logged-in', 'sso-not-sso-login', 'sso-reauth-required', 'sso-unavailable', 'method-unknown'])('토큰을 못 받은 앱 오류 %s 를 안내 문구로 바꾸고 pims 에 보내지 않는다', async (code) => {
    const seen: unknown[] = []
    const result = await start((params) => { seen.push(params); return { status: 200, body: '' } }, failWith(code)).call('get', { path: '/x' })
    expect(result).toMatchObject({ ok: false, code })
    expect((result as { message: string }).message).not.toContain(code)
    expect(seen).toEqual([])
  })

  it('재인증은 패널에서 누른 호출이면 앱의 sso.reauth 를 부른다', async () => {
    const fake = createFakeHost({ id: 'pims-api', scope: 'app', calls: { 'sso.reauth': () => true, 'sso.status': () => ({ loggedIn: true, reauthNeeded: false }) } })
    fake.mount(bundle)
    expect(await fake.pressPanel('reauth')).toEqual({ ok: true, result: true })
    expect(await fake.call('status')).toEqual({ ok: true, result: { loggedIn: true, reauthNeeded: false } })
  })

  it('누르지 않은 재인증은 앱이 거절하고 안내 문구로 바꾼다', async () => {
    const fake = createFakeHost({ id: 'pims-api', scope: 'app', calls: { 'sso.reauth': () => true } })
    fake.mount(bundle)
    const result = await fake.call('reauth')
    expect(result).toMatchObject({ ok: false, code: 'not-allowed' })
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
