// pims API 시험 서비스 — 패널이 준 경로로 pims 를 GET 해서 상태 코드와 본문을 돌려준다.
// 토큰은 만지지 않는다: host.fetch 에 auth: 'sso' 를 주면 앱이 게이트웨이 SSO 의 IdP(Keycloak) 토큰을 Bearer 로 붙인다(desktop #2819).
// 토큰 보관 · 만료 · 401 뒤 재발급 · 다시 로그인 안내는 앱이 한다.
const PIMS_ORIGIN = 'https://npims-dev.skax.co.kr'

/** 앱이 주는 오류 코드 → 패널에 보일 문구. 없는 코드는 코드 그대로 보인다 */
const MESSAGES = {
  'sso-not-logged-in': '앱에 SSO 로 로그인하지 않았습니다. 설정에서 SSO 로그인을 한 뒤 다시 시도하세요.',
  'sso-reauth-required': '로그인이 만료됐습니다. [재인증] 을 누르고 브라우저에서 로그인한 뒤 다시 호출하세요.',
  'sso-unavailable': '게이트웨이가 로그인 서버에 닿지 못했습니다. 잠시 뒤 다시 시도하세요.',
  'not-allowed': '재인증은 버튼을 누른 직후에만 시작할 수 있습니다. [재인증] 을 다시 누르세요.',
  'method-unknown': '이 앱은 아직 재인증 · 로그인 상태 확인을 지원하지 않습니다(desktop #2830 이 들어간 앱이 필요합니다).',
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
      const init = { auth: 'sso', method, headers: { 'accept-language': 'ko' } }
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
        const response = await host.fetch(PIMS_ORIGIN + path, init)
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
