# pims-api — pims API 시험

앱의 SSO 로그인으로 pims 개발 서버(`https://npims-dev.skax.co.kr`) API 를 불러(GET · POST) 상태 코드와 결과 JSON 을 패널에 보여 주는 개발자용 시험 플러그인입니다. [재인증] 으로 다시 로그인 흐름도 확인합니다.

## 역할

- 하는 일: 패널에서 GET · POST 를 고르고 경로(기본 `/api/common/users/info`, POST 면 JSON 본문)를 넣어 [호출] 하면 서비스가 pims 를 부르고, 상태 코드 · 걸린 시간 · 본문을 보여 줍니다. [재인증] 은 앱이 브라우저로 게이트웨이 `/gateway/sso/idp_reauth` 를 열게 하고(desktop #2830), 끝날 때까지 로그인 상태를 다시 묻습니다. "이번 기록" 은 패널을 닫으면 지워집니다.
- 토큰: 서비스가 `host.call('sso.token')` 으로 앱이 게이트웨이(`/gateway/sso/idp_token`)에서 받은 IdP(Keycloak) 사용자 토큰을 받아 `Authorization: Bearer` 로 직접 붙입니다(desktop #2941 — 옛 `auth: 'sso'` 는 없어졌습니다). pims 가 401 이면 `{ fresh: true }` 로 한 번 새로 받아 다시 보냅니다. 보관 · 만료 · 다시 로그인 알림은 앱이 합니다. 토큰은 패널로 넘기지 않습니다.
- 앱에 닿는 자리: 서비스(`service`)와 오른쪽 패널(`entry`).
- 범위: `scope: "app"` — 사용자 계정으로 부르는 것이라 프로젝트와 상관이 없습니다.
- 권한:
  - `service` — 요청을 서비스가 맡습니다(패널은 `service.call` 만).
  - `network` — pims 개발 서버로 요청합니다. (desktop #2829 부터 주소마다 허용을 묻지 않습니다.)
  - `identity` — 앱의 SSO 로그인 토큰을 받아 요청에 붙입니다(설치 창에 "로그인 토큰 사용").

## 구성

| 파일 · 폴더 | 하는 일 |
|---|---|
| `plugin.json` | manifest — `scope: "app"` · 권한 `service` · `network` · `identity` · `service`(`main: "service.mjs"`, `api: 1`) |
| `service/index.mjs` | 서비스 원본 — 패널이 부르는 `expose`: `get({ path, method?, body? })` → `host.call('sso.token')` 으로 받은 토큰을 붙여 pims 주소 + 경로로 `host.fetch` (401 이면 `fresh` 로 한 번 더), `{ ok, status, ms, body }` 또는 `{ ok: false, code, message }` · `reauth()` → `host.call('sso.reauth')` · `status()` → `host.call('sso.status')`(`{ loggedIn, reauthNeeded }`). 받는 소식은 없다 |
| `index.html` | 패널 — 로그인 → 요청 → 응답 흐름 · 메서드 · 경로 · JSON 본문 · [호출] · [재인증] · 결과 · 이번 기록. `<form>` 은 쓰지 않는다(샌드박스가 submit 을 막는다) |
| `design/mock.html` | 화면 시안(zip 에 안 들어간다) |
| `build.mjs` | `service/index.mjs` 를 `service.mjs` 한 파일로 묶는다(`--dir` 지원) |
| `tests/service.test.ts` | SDK 가짜 host 로 요청 모양 · 오류 문구 · 경로 검사를 본다 |
| `changes.txt` | 업데이트 창에 보일 바뀐 것 |

## 개발

- 묶기: `node plugins/pims-api/build.mjs` → `build/pims-api.zip`, `--dir` 이면 `build/pims-api/` 폴더(앱 개발 모드가 연결한다).
- 테스트: `npm test -- --project pims-api`.
- 앱에서 본 것: 0.2.35 앱에서 GET `/api/common/users/info` 가 200(2026-12-02, 옛 `auth: 'sso'` 방식).
- 0.3.0 부터 `sso.token` 이 있는 앱(desktop #2941)이 필요하다. 옛 앱에서는 [호출] 이 `method-unknown`(앱 업데이트 안내)이다. 0.2.49 앱에서 GET `/api/common/users/info` 200 확인(2026-12-31). 앱의 로그인 키가 SSO 로 받은 것이 아니면(비밀번호 로그인 · 직접 넣은 키) 게이트웨이가 403 → `sso-not-sso-login`(desktop #2943) — "SSO 로 다시 로그인" 안내.
- 앱에서 못 본 것: POST 와 [재인증] · 로그인 상태 — `sso.reauth` · `sso.status` 는 desktop #2832(0.2.36)부터다(옛 앱은 `method-unknown` 안내). `sso.reauth` 는 패널이 보이고 포커스가 있을 때 사용자가 누른 `service.call` 뒤 30초 안에만 된다(아니면 `not-allowed`). 패널은 가짜 부모 창으로 GET · POST 본문 검사 · 재인증 흐름만 확인했다.
- 배포: `categories.json` 에 `dev-tool`. 머지 뒤 `npm run release -- pims-api` (docs/guides/publish.md).
