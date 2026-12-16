# sql-tuning 설정 화면 — 칸마다 입력 / URL 한 줄 (0.16.0)

## 목표
DB 연결 정보를 두 가지로 받는다. 하나는 지금처럼 칸마다, 하나는 스프링 설정 등에서 복사한 접속 URL 한 줄.
앱의 설정 페이지 기능(desktop #2835 — `plugin.json` 옆 `settings.html` 이 있으면 앱 폼 대신 그린다)을 쓴다.

## 하지 않는 것
- URL 을 따로 저장하지 않는다 — 새 설정 칸 · 서버 · 서비스 변경 없음.
- SID 형식(`host:1521:SID`) · TNS 기술자(`(DESCRIPTION=…)`) · TNS 별칭 지원. 안내만 한다.
- 마지막에 고른 방식 기억(페이지는 저장소를 쓸 수 없다).

## 1. 화면
- 맨 위 두 갈래 선택: [칸마다 입력] (처음 선택) / [URL 한 줄].
- 칸마다 입력: 호스트(필수) · 포트 · 서비스 이름(필수) · 아이디(필수) · 비밀번호 · 스키마 — 지금 앱 폼과 같은 칸.
- URL 한 줄: 주소 한 칸 + 해석 결과 한 줄(`호스트 localhost · 포트 1521 · 서비스 FREEPDB1`) 또는 오류 한 줄. 아래에 아이디 · 비밀번호 · 스키마 칸.
- 갈래를 바꿔도 값은 이어진다 — URL 을 해석한 값이 칸에 들어가 있으므로 [칸마다 입력] 으로 가면 그대로 보인다. [URL 한 줄] 로 갈 때 주소 칸은 지금 칸 값으로 만든 `host:port/service` 로 채운다.
- 비밀번호: 저장된 값이 있으면(`saved`) 「저장됨 — 비워 두면 그대로」.
- [연결 확인]: `canCheck` 일 때만 보이고 결과 한 줄(오류면 오류 색).
- 라이트 · 다크(`theme`), 좁은 폭에서 한 줄 한 칸. 높이는 `settings.resize` 로 알린다.
- 시각 시안은 디자이너 에이전트가 만들고 사용자 확인 뒤 구현한다.

## 2. URL 해석 (`settings-url.js`, 순수 함수 `parseOracleUrl(text)`)
받는 형식(앞뒤 공백 무시, 대소문자 무관한 접두어):

| 입력 | 결과 |
|---|---|
| `jdbc:oracle:thin:@host:1521/SVC` · `jdbc:oracle:thin:@//host:1521/SVC` | host · port · service |
| `host:1521/SVC` · `//host/SVC` (포트 생략) | host · (port 없음) · service |
| `oracle://user:pw@host:1521/SVC` | host · port · service · user · password |
| `jdbc:oracle:thin:user/pw@host:1521/SVC` | 같은 넷 + user · password |
| IPv6 `[::1]:1521/SVC` | host `::1` |

- 결과 `{ ok: true, host, port?, service, user?, password? }` 또는 `{ ok: false, reason }` — reason 은 `empty` · `sid`(`host:port:SID`) · `descriptor`(`(DESCRIPTION`) · `invalid`.
- 포트는 1~65535 정수만, 아니면 `invalid`. 서비스 뒤 `?…` 질의는 버린다. `%` 인코딩은 푼다.
- 해석 성공 → host · port · service 칸을 바꾼다. user · password 가 들어 있으면 그 칸도 바꾸고, 주소 칸에서는 계정 부분을 지운다(비밀번호가 화면에 남지 않게).
- 실패 → 칸은 그대로, 오류 한 줄. `sid` 는 「SID 형식은 아직 지원하지 않습니다 — 칸마다 입력으로 서비스 이름을 넣어 주세요」.

## 3. 앱 통로
- `settings.init` 을 받으면 값을 칸에 넣고 곧바로 `settings.change` 한 번.
- 입력마다 `settings.change { values }` — 값은 선언한 키(host · port · service · user · password · schema)만, 비밀번호는 사용자가 이 창에서 넣은 것만(비우면 앱이 저장된 값을 둔다).
- `settings.check { values }` → `{ text, isError }`.
- `settings.resize { height }` 는 ResizeObserver 로.

## 4. 바뀌는 파일
- `plugins/sql-tuning/settings.html` (새) · `settings-url.js` (새, 일반 스크립트 — 앱은 `type="module"` 을 끼우지 않는다. 브라우저에서는 전역 `parseOracleUrl`)
- `plugin.json` — `permissions` 에 `secrets`(설정 페이지가 비밀번호 칸을 그리려면 필요, 없으면 앱이 자기 폼을 연다), `version` 0.16.0, `details` 한 줄
- `build.mjs` — zip 에 두 파일을 싣는다
- `README.md` — 역할(권한 `secrets` 이유) · 구성(두 파일) · 개발(옛 앱에서는 앱 폼)
- `changes.txt` — 한 줄
- `tests/service.test.ts` — `secrets` 를 두지 않는다는 기대를 "설정 페이지 때문에 둔다, 서비스 · 패널은 secrets.* 를 부르지 않는다" 로 바꾼다
- `tests/settings-page.test.ts` (새) — `settings-url.js` 를 `node:vm` 으로 읽어 2절 표의 형식 · 실패 사유 · 포트 범위 · 인코딩 · 계정 분리를 본다. zip 목록에 두 파일이 있는지도

## 5. 감수할 점
- `secrets` 권한이 늘어 업데이트 때 다시 허락받는다(표준 6번 — PR 에 이유).
- 설정 페이지는 desktop `dev` 에만 있다. 배포된 앱에서는 앱 폼(칸마다 입력)만 보인다 — 거절되지 않는다.
- 브라우저에서 화면을 직접 확인하는 것은 디자이너 에이전트의 렌더링으로 하고, 앱 안 확인은 desktop dev 빌드에서 한다. 못 하면 PR 에 "확인 못 한 것" 으로 적는다.

## 6. 버전
`dev` 0.15.0 위의 0.16.0. 머지 전인 0.15.2(buffers-total) · 0.14.0(plugin-dir) 이 먼저 들어가면 머지 순서에 맞춰 올린다.
