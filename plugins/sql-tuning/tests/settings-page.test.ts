// 설정 화면(settings.html)의 [URL 한 줄] 해석(settings-url.js)과 zip 에 실리는지 — 화면이 앱 대화상자 안에서 그려지는 것 · 앱 통로는 앱에서 확인한다(여기서 못 본다).
// settings-url.js 는 일반 스크립트라(앱이 설정 화면에 module 스크립트를 끼우지 않는다) node:vm 으로 읽어 전역 SqlTuningUrl 을 꺼낸다.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const here = path.resolve(import.meta.dirname, '..')
type Parsed =
  | { ok: true; host: string; port?: string; service: string; user?: string; password?: string; cleaned: string }
  | { ok: false; reason: 'empty' | 'sid' | 'descriptor' | 'invalid' }
const sandbox: { SqlTuningUrl?: { parseOracleUrl(text: unknown): Parsed; urlFromFields(values: Record<string, string>): string } } = {}
runInNewContext(readFileSync(path.join(here, 'settings-url.js'), 'utf8'), sandbox)
const { parseOracleUrl, urlFromFields } = sandbox.SqlTuningUrl!
// vm 안에서 만든 객체는 다른 realm 이라 toEqual 의 프로토타입 비교를 피해 JSON 으로 옮긴다
const parse = (text: unknown): Parsed => JSON.parse(JSON.stringify(parseOracleUrl(text)))

describe('parseOracleUrl — 받는 형식', () => {
  it.each([
    ['jdbc:oracle:thin:@localhost:1521/FREEPDB1', { host: 'localhost', port: '1521', service: 'FREEPDB1' }],
    ['jdbc:oracle:thin:@//db.local:1521/SVC.example', { host: 'db.local', port: '1521', service: 'SVC.example' }],
    ['  JDBC:ORACLE:THIN:@//db:1521/SVC  ', { host: 'db', port: '1521', service: 'SVC' }],
    ['host:1521/SVC', { host: 'host', port: '1521', service: 'SVC' }],
    ['//host/SVC', { host: 'host', service: 'SVC' }],
    ['[::1]:1521/SVC', { host: '::1', port: '1521', service: 'SVC' }],
    ['jdbc:oracle:thin:@h:1521/svc?oracle.net.ssl=true', { host: 'h', port: '1521', service: 'svc' }],
    ['h:01521/svc/instance', { host: 'h', port: '1521', service: 'svc' }],
  ])('%s', (text, expected) => {
    const result = parse(text)
    expect(result).toMatchObject({ ok: true, ...expected })
    if (result.ok && !('port' in expected)) expect(result.port).toBeUndefined()
  })
})

describe('parseOracleUrl — 계정이 든 주소', () => {
  it('JDBC user/pw@ — 비밀번호에 @ 가 있어도 마지막 @ 로 가르고, 남길 글에서는 계정을 뺀다', () => {
    expect(parse('jdbc:oracle:thin:tuner/p@ss@db:1521/SVC')).toEqual({ ok: true, host: 'db', port: '1521', service: 'SVC', user: 'tuner', password: 'p@ss', cleaned: 'jdbc:oracle:thin:@db:1521/SVC' })
  })

  it('oracle://user:pw@ — % 인코딩을 풀고 남길 글에서 user:pw@ 를 뺀다', () => {
    expect(parse('oracle://tu%40ner:p%3Aw@h:1521/FREE%20PDB')).toEqual({ ok: true, host: 'h', port: '1521', service: 'FREE PDB', user: 'tu@ner', password: 'p:w', cleaned: 'oracle://h:1521/FREE%20PDB' })
  })

  it('계정이 없으면 남길 글은 입력 그대로(앞뒤 공백만 뺀다)', () => {
    expect(parse(' host:1521/SVC ')).toMatchObject({ cleaned: 'host:1521/SVC' })
    expect(parse('host:1521/SVC')).not.toHaveProperty('user')
  })
})

describe('parseOracleUrl — 받지 않는 것', () => {
  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [undefined, 'empty'],
    ['jdbc:oracle:thin:@localhost:1521:XE', 'sid'],
    ['localhost:XE', 'sid'],
    ['jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=h)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=S)))', 'descriptor'],
    ['host:0/S', 'invalid'],
    ['host:65536/S', 'invalid'],
    ['host:1521', 'invalid'],
    ['host', 'invalid'],
    ['jdbc:oracle:thin:@', 'invalid'],
  ])('%j → %s', (text, reason) => {
    expect(parse(text)).toEqual({ ok: false, reason })
  })

  it('포트 경계값 1 · 65535 는 받는다', () => {
    expect(parse('h:1/S')).toMatchObject({ ok: true, port: '1' })
    expect(parse('h:65535/S')).toMatchObject({ ok: true, port: '65535' })
  })
})

describe('urlFromFields — 칸 → 주소 칸', () => {
  it('host:port/service, 포트가 없으면 빼고, IPv6 는 [] 로 감싼다', () => {
    expect(urlFromFields({ host: 'localhost', port: '1521', service: 'FREEPDB1' })).toBe('localhost:1521/FREEPDB1')
    expect(urlFromFields({ host: 'h', port: '', service: 'S' })).toBe('h/S')
    expect(urlFromFields({ host: '::1', port: '1521', service: 'S' })).toBe('[::1]:1521/S')
  })

  it('호스트나 서비스가 없으면 빈 글', () => {
    expect(urlFromFields({ host: 'h', port: '1521', service: '' })).toBe('')
    expect(urlFromFields({ host: '', port: '', service: 'S' })).toBe('')
  })

  it('만든 글을 다시 해석하면 같은 칸이 나온다', () => {
    const values = { host: '::1', port: '1521', service: 'FREEPDB1' }
    expect(parse(urlFromFields(values))).toMatchObject({ ok: true, ...values })
  })
})

describe('settings.html', () => {
  const page = readFileSync(path.join(here, 'settings.html'), 'utf8')
  const manifest = JSON.parse(readFileSync(path.join(here, 'plugin.json'), 'utf8')) as { settings: { key: string }[]; permissions: string[] }

  it('해석 스크립트를 상대 경로 일반 스크립트로 읽는다(module 이면 앱이 끼우지 않는다)', () => {
    expect(page).toMatch(/<script src="settings-url\.js"><\/script>/)
    expect(page).not.toMatch(/type="module"/)
  })

  it('보내는 값의 키가 plugin.json 의 설정 칸과 같다 — 선언에 없는 키는 앱이 버린다', () => {
    // 연결 1 은 FIELDS 그대로, 연결 2~4 는 conn<N>_ — keyOf 와 같은 규칙으로 펼친다
    const fields = /const FIELDS = \[([^\]]+)\]/.exec(page)?.[1]?.match(/'(\w+)'/g)?.map((key) => key.slice(1, -1)) ?? []
    const keys = [1, 2, 3, 4].flatMap((n) => fields.map((field) => (n === 1 ? field : `conn${n}_${field}`)))
    expect(keys.sort()).toEqual(manifest.settings.map((setting) => setting.key).sort())
  })

  it('비밀번호 칸이 있으니 secrets 권한이 있어야 앱이 이 화면을 띄운다', () => {
    expect(manifest.permissions).toContain('secrets')
  })

  it('바깥 자원을 부르지 않는다', () => {
    expect(page).not.toMatch(/<(script|link)[^>]+(src|href)="(https?:)?\/\//i)
  })

  it('zip(build.mjs) 에 화면과 해석 스크립트를 싣는다', () => {
    const build = readFileSync(path.join(here, 'build.mjs'), 'utf8')
    expect(build).toContain("'settings.html'")
    expect(build).toContain("'settings-url.js'")
  })
})
