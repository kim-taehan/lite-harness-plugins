// 설정 화면(settings.html)의 [URL 한 줄] — 붙여 넣은 Oracle 접속 URL 을 칸(host · port · service · user · password)으로 나눈다.
// 일반 스크립트다: 앱은 설정 화면에 같은 폴더의 type="module" 스크립트를 끼우지 않는다. 화면과 테스트(node:vm)는 전역 SqlTuningUrl 로 쓴다.
// URL 은 저장하지 않는다 — 나눈 값이 plugin.json 의 설정 칸에 그대로 저장되고 서버는 지금처럼 칸으로 접속한다.
;(function (global) {
  'use strict'

  const PORT_MAX = 65535

  /** % 인코딩을 풀고, 깨진 인코딩이면 글 그대로 */
  function decode(text) {
    try {
      return decodeURIComponent(text)
    } catch {
      return text
    }
  }

  /**
   * jdbc:oracle:thin:@host:1521/SVC · jdbc:oracle:thin:@//host:1521/SVC · jdbc:oracle:thin:user/pw@host:1521/SVC ·
   * host:1521/SVC · //host/SVC · oracle://user:pw@host:1521/SVC · [::1]:1521/SVC
   * → { ok: true, host, port?, service, user?, password?, cleaned } — cleaned 는 계정 부분을 뺀 입력(비밀번호가 화면에 남지 않게)
   * → { ok: false, reason } — empty · sid(host:port:SID) · descriptor((DESCRIPTION=…)) · invalid
   */
  function parseOracleUrl(text) {
    const input = typeof text === 'string' ? text.trim() : ''
    if (!input) return { ok: false, reason: 'empty' }

    const prefix = /^jdbc:oracle:thin:/i.exec(input)?.[0] ?? /^oracle:\/\//i.exec(input)?.[0] ?? ''
    const isUrl = /^oracle:\/\//i.test(prefix)
    let rest = input.slice(prefix.length)
    let user
    let password
    let cleaned = input

    // 계정 — 마지막 @ 앞(비밀번호에 @ 가 있어도). oracle:// 은 user:pw, JDBC 는 user/pw
    const at = rest.lastIndexOf('@')
    if (at !== -1 && !rest.startsWith('(')) {
      const account = rest.slice(0, at)
      if (account) {
        const cut = account.indexOf(isUrl ? ':' : '/')
        user = cut === -1 ? account : account.slice(0, cut)
        password = cut === -1 ? undefined : account.slice(cut + 1)
        if (isUrl) {
          user = decode(user)
          if (password !== undefined) password = decode(password)
        }
        // 화면에 남길 글: oracle:// 은 user:pw@ 를 통째로, JDBC 는 @ 를 남긴다(jdbc:oracle:thin:@host…)
        cleaned = prefix + (isUrl ? '' : '@') + rest.slice(at + 1)
      }
      rest = rest.slice(at + 1)
    }
    rest = rest.replace(/^\/\//, '')
    if (rest.startsWith('(')) return { ok: false, reason: 'descriptor' }

    // host[:port]:SID — 서비스 이름이 아니라 SID 다
    if (/^(\[[^\]]+\]|[^:/?\s]+)(:\d+)?:[^/:?\s]+$/.test(rest) && !/^(\[[^\]]+\]|[^:/?\s]+):\d+$/.test(rest)) return { ok: false, reason: 'sid' }

    const match = /^(\[[^\]]+\]|[^:/?\s[\]]+)(?::(\d+))?\/([^/?\s:]+)(?:[/?:].*)?$/.exec(rest)
    if (!match) return { ok: false, reason: 'invalid' }
    const port = match[2]
    if (port !== undefined && (Number(port) < 1 || Number(port) > PORT_MAX)) return { ok: false, reason: 'invalid' }
    const host = match[1].replace(/^\[(.*)\]$/, '$1')
    const service = decode(match[3])
    if (!host || !service) return { ok: false, reason: 'invalid' }
    return {
      ok: true,
      host,
      ...(port !== undefined && { port: String(Number(port)) }),
      service,
      ...(user && { user }),
      ...(password && { password }),
      cleaned,
    }
  }

  /** 칸 → [URL 한 줄] 로 옮길 때 주소 칸에 넣을 글 — host:port/service, 호스트 · 서비스가 없으면 빈 글 */
  function urlFromFields(values) {
    const host = String(values?.host ?? '').trim()
    const service = String(values?.service ?? '').trim()
    if (!host || !service) return ''
    const port = String(values?.port ?? '').trim()
    return `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}${port ? `:${port}` : ''}/${service}`
  }

  global.SqlTuningUrl = { parseOracleUrl, urlFromFields }
})(globalThis)
