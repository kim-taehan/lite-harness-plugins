// pims API 시험 서비스 — 패널이 준 경로로 pims 를 GET 해서 상태 코드와 본문을 돌려준다.
// 토큰: host.call('sso.token') 으로 게이트웨이 SSO 의 IdP(Keycloak) 사용자 토큰을 받아 Authorization: Bearer 로 직접 붙인다(desktop #2941 — 옛 auth: 'sso' 는 없어졌다).
// pims 가 401 이면 { fresh: true } 로 한 번 새로 받아 다시 보낸다. 토큰 보관 · 만료 · 다시 로그인 알림은 앱이 한다. 토큰은 패널로 넘기지 않는다.
const PIMS_ORIGIN = 'https://npims-dev.skax.co.kr'

/** 앱이 주는 오류 코드 → 패널에 보일 문구. 없는 코드는 코드 그대로 보인다 */
const MESSAGES = {
  'sso-not-logged-in': '앱에 SSO 로 로그인하지 않았습니다. 설정에서 SSO 로그인을 한 뒤 다시 시도하세요.',
  'sso-not-sso-login': '앱이 SSO 가 아닌 방식(비밀번호 로그인 · 직접 넣은 키)으로 로그인돼 있어 SSO 토큰을 받을 수 없습니다. 설정에서 SSO 로 다시 로그인한 뒤 다시 시도하세요.',
  'sso-reauth-required': '로그인이 만료됐습니다. [재인증] 을 누르고 브라우저에서 로그인한 뒤 다시 호출하세요.',
  'sso-unavailable': '게이트웨이가 로그인 서버에 닿지 못했습니다. 잠시 뒤 다시 시도하세요.',
  'not-allowed': '재인증은 버튼을 누른 직후에만 시작할 수 있습니다. [재인증] 을 다시 누르세요.',
  'method-unknown': '이 앱은 아직 SSO 토큰 · 재인증을 지원하지 않습니다. 앱을 최신 버전으로 업데이트하세요.',
}

export default (host) =>
  class PimsApi extends host.Service {
    constructor(ctx) {
      super(ctx)
      this.expose('get', (params) => this.get(params))
      // 재인증 (desktop #2830) — 앱이 브라우저로 게이트웨이 /gateway/sso/idp_reauth 를 연다. 사용자가 패널에서 누른 직후에만 된다(아니면 not-allowed)
      this.expose('reauth', () => this.ask('sso.reauth'))
      // 끝났는지는 패널이 몇 초마다 status 로 묻는다 → { loggedIn, reauthNeeded }
      this.expose('status', () => this.ask('sso.status'))
    }

    async ask(method) {
      try {
        return { ok: true, result: await host.call(method) }
      } catch (error) {
        const code = error?.code
        return { ok: false, code, message: MESSAGES[code] ?? `앱에 묻지 못했습니다: ${code ?? error?.message ?? error}` }
      }
    }

    async get(params) {
      const path = params?.path
      if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return { ok: false, message: '경로는 / 로 시작해야 합니다 (예: /api/common/users/info).' }
      // host.fetch 는 GET · POST 만 된다. POST 본문은 JSON 글 — 틀린 JSON 은 보내지 않는다
      const method = params?.method ?? 'GET'
      if (method !== 'GET' && method !== 'POST') return { ok: false, message: '메서드는 GET 또는 POST 만 됩니다.' }
      const init = { method, headers: { 'accept-language': 'ko' } }
      if (method === 'POST') {
        const body = params?.body ?? ''
        if (typeof body !== 'string') return { ok: false, message: '본문은 JSON 글이어야 합니다.' }
        if (body.trim() !== '') {
          try { JSON.parse(body) } catch (error) { return { ok: false, message: `본문이 올바른 JSON 이 아닙니다: ${error.message}` } }
          init.body = body
          init.headers['content-type'] = 'application/json'
        }
      }
      try {
        const started = Date.now()
        const send = async (fresh) => {
          const { token } = await host.call('sso.token', { fresh })
          return host.fetch(PIMS_ORIGIN + path, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } })
        }
        const first = await send(false)
        const response = first.status === 401 ? await send(true) : first
        const text = await response.text()
        const ms = Date.now() - started
        let body = text
        try { body = JSON.parse(text) } catch { /* JSON 이 아니면 글 그대로 */ }
        return { ok: true, status: response.status, ms, body }
      } catch (error) {
        const code = error?.code
        return { ok: false, code, message: MESSAGES[code] ?? `요청하지 못했습니다: ${code ?? error?.message ?? error}` }
      }
    }
  }
