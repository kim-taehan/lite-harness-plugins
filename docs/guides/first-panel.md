[← 가이드 목록](../README.md)

# 첫 패널 플러그인 만들기

오른쪽 패널에 탭 하나를 더하는 가장 작은 플러그인을 만듭니다. 파일은 셋(manifest · 패널 HTML · 서비스), 빌드는 없습니다.

*약 15분 · 권한: service · project · chat*

> **패널은 화면, 앱 기능과 상태는 서비스.** 패널(iframe)이 앱 통로로 부를 수 있는 것은 서비스 부르기(`service.call` · `service.list`) · 서비스 소식 받기(`events.subscribe`) · 화면 전용 몇 가지(`panel.*` · `settings.open` · `chat.current`)뿐입니다(desktop #1642). `storage` · `project` · `chat.compose` 같은 앱 기능을 패널이 직접 부르면 `method-unknown` 이 돌아옵니다 — 그런 일은 **서비스**(앱 안에서 도는 코드)가 `host.call` 로 부르고, 패널은 `service.call` 로 서비스에 묻습니다.
> 이 가이드는 그 구조의 가장 작은 예입니다. 앱 기능이 필요 없는 순수 화면(계산기 · 뷰어)이면 서비스 없이 패널만 두어도 됩니다. 서비스를 더 깊이 쓰려면 → [서비스 플러그인 만들기](service-plugin.md).

## 만들 것

**메모장** 패널을 만듭니다. 오른쪽 패널의 `+` 메뉴에서 열면

- 지금 프로젝트 이름을 보여 주고 (서비스가 `project.info`)
- 적은 메모를 플러그인 저장소에 남겨 다시 열어도 그대로 있고 (서비스가 `storage.get` · `storage.set`)
- [AI 에게 보내기] 를 누르면 그 메모로 새 대화를 엽니다 (서비스가 `chat.compose`).

## 준비물

- Lite Harness 앱 ([Releases](https://github.com/kim-taehan/lite-harness-plugins/releases) 의 `app-v<버전>`)
- 텍스트 편집기, 그리고 `zip` 명령 (macOS 기본 · Windows 는 탐색기의 "압축(ZIP) 폴더" 로도 됩니다)
- HTML · JavaScript 기초

## 플러그인은 어떻게 도나

패널 플러그인은 zip 하나입니다. 맨 위에 `plugin.json`(manifest)이 있고, 그것이 가리키는 **진입 HTML** 이 오른쪽 패널 탭이 됩니다.

- HTML 은 **sandbox iframe** 에서 돕니다. 바깥 스크립트 · 스타일 · 이미지 · 글꼴과 `fetch` 는 CSP 로 막힙니다.
- 같은 zip 의 스크립트 · 스타일시트 · 이미지는 진입 HTML 이 상대 경로로 적으면 앱이 읽어 넣어 줍니다 — 아래 [같은 zip 의 파일 쓰기](#같은-zip-의-파일-쓰기). 작은 패널은 한 파일에 다 넣어도 됩니다.
- 앱에 무언가를 부탁하는 길은 `parent.postMessage` 하나(**앱 통로**)입니다. 앱은 메시지가 어느 iframe 에서 왔는지로 플러그인을 알아보고, 패널이 부를 수 있는 메서드만 manifest 의 `permissions` 를 보고 들어 줍니다 — [아래 표](#앱-통로와-권한).
- 앱 기능은 `plugin.json` 의 `service` 가 가리키는 **서비스**(`.mjs` 한 파일)가 앱 프로세스 안에서 `host.call` 로 부릅니다. 서비스는 기본으로 꺼져 있고, 설치할 때 사용자가 동의하면 켜집니다.

## 1. 폴더와 plugin.json

저장소의 `plugins/` 아래에 플러그인 id 와 같은 이름으로 폴더를 만듭니다. (저장소에 올리지 않을 거면 아무 폴더여도 됩니다.)

`plugins/hello-panel/plugin.json`

```json
{
  "id": "hello-panel",
  "name": "메모장",
  "description": "프로젝트 이름을 보여 주고, 적은 메모를 남기고, AI 에게 보내는 예제 패널",
  "details": "오른쪽 패널의 + 메뉴에서 메모장을 엽니다.\n적은 메모는 이 PC 의 플러그인 저장소에만 남습니다.",
  "version": "0.1.0",
  "entry": "index.html",
  "scope": "app",
  "permissions": ["service", "project", "chat"],
  "service": { "main": "service.mjs", "api": 1 }
}
```

| 필드 | 규칙 |
|---|---|
| `id` | 소문자 · 숫자 · `-`, 3~40자. 폴더 이름 · 설정 키로 쓰입니다. 앱 기능 이름과 겹치면 거절 |
| `name` · `description` | 카드 제목(80자)과 한 줄 설명(300자) |
| `details` | 선택. 카드를 펼치면 보이는 긴 설명(2000자, 글만 — HTML 아님). 켜는 법 · 쓰는 법은 여기에 |
| `version` | semver (`0.1.0`). 앱은 더 높은 버전만 업데이트로 받습니다 |
| `entry` | 패널 HTML (`.html` · `.htm`), manifest 기준 상대 경로. 패널이 없는 플러그인(서비스만)은 생략합니다 |
| `pages` | 선택(베타). 패널 화면을 여러 장으로 — 이름 → HTML 경로. 쓰면 `litecode` 도 적습니다. 아래 [화면 여러 장](#화면-여러-장--pages-베타) |
| `scope` | `"app"`(앱 전체) · `"project"`(프로젝트별). 새 플러그인은 필수 — [먼저 정할 것](../README.md#먼저-정할-것-앱-전체용인가-프로젝트별인가). 메모장은 어느 프로젝트에서나 같으니 `app` |
| `permissions` | 선택. 아래 [권한 표](#앱-통로와-권한)의 값만. 서비스가 부르는 앱 기능의 권한도 여기에 적습니다 |
| `service` | 선택. 서비스 번들 `{ main, api, inject?, events? }` — `main` 은 폴더 안 `.mjs` 한 파일, `api` 는 호스트 API 버전(`1` · `2`, `host.db` 는 2). `service` 권한과 같이만 씁니다 |
| `litecode` | 선택. 필요한 최소 앱 버전 — 낮은 앱은 설치를 거절합니다 |

> **모르는 필드는 설치 거절입니다.** `permisions` 같은 오타가 조용히 넘어가 권한이 빠진 채 설치되지 않게 하려는 것입니다. 메모용 필드를 manifest 에 넣지 마세요. 옛 선언(`tools` · `mcp` · `lsp` · `skills` · `agents` · `grammars` · `locale` · `type`)도 모르는 필드로 거절됩니다. 옛 이름 `extension.json` 도 읽지만 새 플러그인은 `plugin.json` 으로 씁니다.

## 2. 서비스와 패널 HTML

### 서비스

서비스는 패널이 부를 메서드를 `expose` 로 내고, 그 안에서 앱 기능을 `host.call(메서드, 인자, { directory })` 로 부릅니다. 두 번째 인자의 `directory` 는 패널이 열린 프로젝트 폴더입니다(프로젝트가 없으면 없음). 의존성이 없으니 이 파일 그대로가 번들입니다(cordis 를 가져오지 않고, 바깥 요청은 `host.fetch` 만 — 표준 24번).

`plugins/hello-panel/service.mjs`

```js
// 메모장 서비스 — 패널이 service.call 로 부르는 메서드를 낸다. 앱 기능은 host.call 로 부른다
export default (host) =>
  class Memo extends host.Service {
    constructor(ctx) {
      super(ctx)
      this.expose('project', async (_params, { directory } = {}) => {
        if (directory === undefined) return null
        const { name } = await host.call('project.info', {}, { directory })
        return name
      })
      this.expose('load', async () => (await host.call('storage.get', { key: 'memo' })) ?? '')
      this.expose('save', async ({ text }) => {
        await host.call('storage.set', { key: 'memo', value: text })
        return null
      })
      this.expose('send', async ({ text }, { directory } = {}) => {
        await host.call('chat.compose', { text, send: false }, { directory })
        return null
      })
    }
  }
```

### 패널 HTML

짧아서 한 파일 안에 화면 · 스타일 · 스크립트를 다 넣습니다(나누는 법은 아래 [같은 zip 의 파일 쓰기](#같은-zip-의-파일-쓰기)). 맨 위 `call()` 이 앱 통로입니다 — 요청에 번호를 붙여 보내고, 같은 번호의 답을 기다립니다. 패널은 이것으로 `service.call` 만 부릅니다.

`plugins/hello-panel/index.html`

```html
<!doctype html>
<meta charset="utf-8">
<style>
  :root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif; }
  body { margin: 16px; display: grid; gap: 10px; }
  textarea { width: 100%; min-height: 160px; box-sizing: border-box; font: inherit; }
  .muted { opacity: .7; }
</style>
<h3 id="project" class="muted">프로젝트 …</h3>
<textarea id="memo" placeholder="메모를 적으세요"></textarea>
<div>
  <button id="send">AI 에게 보내기</button>
  <span id="status" class="muted"></span>
</div>
<script>
// ── 앱 통로 ──
let next = 0
const waiting = new Map()
function call(method, params) {
  const id = ++next
  parent.postMessage({ litecode: 1, id, method, params }, '*')
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }))
}
addEventListener('message', ({ data }) => {
  const w = data && data.litecode === 1 && waiting.get(data.id)
  if (!w) return
  waiting.delete(data.id)
  data.ok ? w.resolve(data.result) : w.reject(new Error(data.error))
})
const service = (name, params) => call('service.call', { name, params })

// ── 화면 ──
const memo = document.getElementById('memo')
const status = document.getElementById('status')

service('project')
  .then((name) => (document.getElementById('project').textContent = name ?? '열린 프로젝트 없음'))
  .catch((error) => (status.textContent = '서비스에 닿지 못함: ' + error.message))

service('load').then((saved) => (memo.value = saved))

let timer
memo.addEventListener('input', () => {
  clearTimeout(timer)
  timer = setTimeout(async () => {
    await service('save', { text: memo.value })
    status.textContent = '저장됨'
  }, 400)
})

document.getElementById('send').addEventListener('click', () => {
  if (memo.value.trim() === '') return
  service('send', { text: memo.value })
    .catch((error) => (status.textContent = '보내지 못함: ' + error.message))
})
</script>
```

답은 `{ litecode: 1, id, ok: true, result }` 또는 `{ litecode: 1, id, ok: false, error }` 모양이고, `service.call` 의 `result` 는 서비스가 돌려준 값입니다. `error` 는 코드입니다 — 서비스가 꺼져 있거나 올라오는 중이면 `service-off`, 그 프로젝트에서 꺼져 있으면 `not-on`, 서비스 메서드가 던지면 `service-failed`(던진 이유는 넘어오지 않습니다). 화면에 그대로 띄우기보다 경우별로 안내를 다는 편이 좋습니다([막혔을 때](troubleshooting.md#3-패널--서비스의-호출이-실패한다)).

## 3. zip 으로 묶어 설치

폴더 **안에서** 묶어 `plugin.json` 이 zip 맨 위에 오게 합니다. 폴더째 묶으면 manifest 가 한 칸 안에 들어가 설치가 거절됩니다.

터미널

```sh
mkdir -p build
cd plugins/hello-panel
zip -r ../../build/hello-panel.zip . -x '.DS_Store'
```

1. 앱의 **설정 › 기능 › 플러그인** 탭에서 **[플러그인 추가 (zip)]** 을 누르고 zip 을 고릅니다.
2. 설치 확인 카드에 이름 · 설명 · 요청 권한(service · project · chat)이 보입니다. 서비스를 담은 플러그인이라 "앱 안에서 직접 실행됩니다. 출처를 확인했습니다" 에 동의해야 설치되고, 동의하면 서비스가 바로 켜집니다(내 PC 의 zip 은 "서명 없음" 경고도 같이 보입니다).
3. 오른쪽 패널의 `+` 메뉴에 **메모장** 이 생깁니다. 열어 메모를 적고, 탭을 닫았다 다시 열어 메모가 남아 있는지 봅니다.

거절되면 카드에 사유가 나옵니다 — 모르는 필드 · id 모양 · 진입 파일 없음 · 모르는 권한(오타면 맞는 이름을 같이 알려 줍니다) 같은 것들입니다.

## 4. 고치면서 바로 확인하기

고칠 때마다 zip 을 다시 묶지 않아도 됩니다. 앱의 **개발 모드**에 플러그인 폴더를 연결해 두면, 저장할 때마다 앱이 알아서 다시 설치합니다.

개발 모드는 아래 둘 중 하나에만 있습니다. 배포된 일반 앱에는 없습니다.

- desktop 저장소를 받아 `npm run dev` 로 띄운 앱
- 플러그인 개발자용 설치본 **litecode Plugin Dev**. desktop 저장소의 Release 작업을 수동 실행할 때 `variant` 를 `plugin-dev` 로 골라 만듭니다. 만든 설치본은 사전 릴리스 `plugin-dev` 에 덮어 올라갑니다. 일반 설치본과 나란히 설치됩니다.

둘 다 일반 설치본과 저장 공간이 따로라, 평소 쓰는 앱과 나란히 띄워 둘 수 있고 서로의 플러그인이 섞이지 않습니다. 대신 플러그인 설정 값(연결 정보 등)은 여기서 한 번 다시 넣어야 합니다.

1. 설정 › 기능 › 플러그인 › **개발 중** 에서 **[폴더 연결]** 을 누르고 `plugins/hello-panel/` 을 고릅니다. zip 설치와 같은 검사를 거쳐 바로 설치됩니다. 권한 확인 카드는 뜨지 않습니다.
2. `index.html` 이나 `service.mjs` 를 고쳐 저장합니다. 폴더가 바뀌고 1초 동안 조용하면 다시 설치되고(서비스도 새 코드로 다시 올라옵니다), 열려 있는 패널 탭이 새 내용으로 다시 그려집니다. 행에 "… 설치됨" 이 보입니다.
3. 검사에 걸리면 행에 "… 실패 — 앞 설치를 그대로 둡니다" 와 이유가 뜨고, 앞 내용이 그대로 남습니다. 고쳐 저장하면 다시 시도합니다.

- 검사는 zip 설치와 같습니다. 개발 모드에서 통과하면 zip 으로도 통과합니다.
- version 은 올리지 않아도 됩니다. 같은 버전으로 다시 설치해도 새 내용으로 바뀝니다. MCP 서버는 다음 호출 때 새 코드로 뜨고 도구 목록도 다시 받습니다.
- 연결한 플러그인은 목록과 패널 탭에 **DEV** 표시가 붙습니다. **[지금 다시 읽기]** 로 바로 다시 설치하고, **[연결 끊기]** 로 감시를 멈춥니다. 연결을 끊어도 플러그인은 설치된 채로 남습니다.
- 의존성을 묶는 `build.mjs` 가 있는 플러그인(서비스 · MCP 서버 등)은 원본 대신 빌드한 폴더(`build.mjs --dir` 가 낸 `build/<id>/`)를 연결합니다. 메모장처럼 `service.mjs` 가 곧 번들이면 원본 폴더 그대로 됩니다 — [MCP 가이드의 8번](mcp-plugin.md#8-고치면서-바로-확인하기).

개발 모드가 없는 앱에서는 `version` 을 올리고(`0.1.1`) 3번처럼 다시 묶어 설치합니다. 설치 카드에 지금 버전이 같이 보이고 새 버전으로 바뀝니다. 저장소로 나갈 때는 버전이 높아야만 업데이트로 보이니, 올리기 전에 버전을 꼭 올리세요(표준 13번). 권한을 늘리면 앱이 사용자에게 다시 묻습니다.

## 같은 zip 의 파일 쓰기

패널이 커지면 스크립트 · 스타일 · 이미지를 따로 두어도 됩니다. iframe 은 파일을 직접 읽지 못해서, 앱이 진입 HTML 에 **직접 적힌** 참조만 설치 폴더에서 읽어 iframe 안에 넣어 줍니다.

```html
<link rel="stylesheet" href="style.css">
<img src="img/logo.png" alt="">
<script src="lib/chart.js"></script>
<script src="app.js"></script>
```

| 넣어 주는 것 | 넣지 않는 것 |
|---|---|
| `<script src>` — `type` 이 없거나 classic JS 일 때 | `<script type="module">` · 실행 중에 고르는 동적 `import()` |
| `<link rel="stylesheet" href>` | CSS 안의 `url()` · `@import` · 글꼴 |
| `<img src>` | JS 가 나중에 만드는 `<img>` · `<script>` 의 주소 |

- **경로**는 진입 HTML 이 있는 폴더 기준 상대 경로입니다. `?` · `#` 뒤는 떼고, URL 인코딩은 풉니다. 플러그인 폴더 안에 머무는 `..` 는 됩니다.
- 폴더 밖으로 나가는 `..`, 절대 경로(`/` 로 시작), 스킴(`https:` · `data:` 등), 백슬래시(`\`), 폴더 밖을 가리키는 링크는 읽지 않습니다.
- js · css 는 UTF-8 글로, 이미지(png · jpg · jpeg · gif · webp · svg · ico · bmp)는 `data:` 주소로 넣습니다.
- **상한**은 앞에서부터 64개, 하나에 4MB, 합쳐서 32MB 입니다. 넘거나 못 읽은 파일은 조용히 빠지고 패널은 그대로 열립니다. 오류 코드가 없으니, 빠진 게 의심되면 파일 이름 · 경로부터 봅니다.
- 글꼴과 CSS 배경 이미지는 넣어 주지 않습니다. 필요하면 CSS 안에 `data:` 주소로 직접 넣습니다.
- CSP 는 그대로라 바깥 주소(CDN 등)는 여전히 막힙니다(표준 7번). 라이브러리는 zip 에 담아 상대 경로로 적습니다.

## 서비스가 있는 패널

서비스를 같이 담은 플러그인에서 패널은 **화면만** 맡습니다. 상태 · 앱 기능 · 앱 소식은 서비스가 맡고, 패널은 앱 통로 중 주로 두 가지를 씁니다.

```js
const serviceCall = (name, params) => call('service.call', { name, params })   // call() 은 위 2번의 앱 통로

await call('events.subscribe', { events: ['service.update'] })   // 서비스가 host.panel.emit('update', …) 로 밀어 보낸 소식
const snapshot = await serviceCall('state')                       // 서비스가 expose('state', …) 로 낸 메서드
```

- 답은 위와 같은 모양(`{ litecode: 1, id, ok, result }`)이고 `result` 가 서비스가 돌려준 값입니다(JSON 으로 오가는 값만). 서비스가 꺼져 있으면 `service-off`, 그 프로젝트에서 꺼져 있으면 `not-on`, 서비스가 던지면 `service-failed`, `expose` 하지 않은 이름이면 `service-unknown` 입니다.
- 서비스가 밀어 보낸 소식은 이름에 `service.` 가 붙고 권한은 `service` 입니다. 구독은 iframe 이 살아 있는 동안만이라 패널이 시작할 때마다 구독합니다.
- 패널은 상태를 따로 들지 않습니다(서비스가 들고 있고 패널은 읽기만).

패널이 직접 부르지 못하는 일은 서비스가 이렇게 맡습니다.

| 하려는 일 | 서비스에서 |
|---|---|
| `storage.*` · `project.*` · `chat.*` · `network.*` · `settings.*` · `usage.summary` · `panel.notify` | 서비스가 `host.call` 로 같은 이름 · 같은 권한 검사로 부르고 패널에는 `expose` 로 냅니다(패널이 직접 부르면 `method-unknown`) |
| 앱 소식(`chat.turnEnded` · `project.filesChanged` 등) | 서비스의 `ctx.on` 이 받고, 패널이 알아야 하면 `host.panel.emit` 으로 보냅니다 — 아래 [앱 소식 받기](#앱-소식-받기) |
| `mcp.call` · `mcp.status` | 서비스가 `host.call('mcp.call')` 로 **자기가 등록한** 서버를 부릅니다 — [MCP 가이드](mcp-plugin.md) |
| `panel.fullscreen` · `settings.open` | 패널도 부를 수 있고, 서비스는 `host.call` 로 엽니다(그 플러그인 탭이 보이는 탭일 때만 — 아니면 `no-window`) |
| `panel.open`(자기 탭을 오른쪽 패널에 열기) | 서비스만 부릅니다 |
| `secrets.get` | 서비스는 비밀을 읽지 못합니다. 비밀은 설정 `secret` 칸 + `${secret:}` → MCP 서버 환경 변수로만 |
| `panel.args` · `fileActions` 로 열린 파일 | 패널이 받습니다(서비스에는 받을 탭이 없어 못 부름) |
| `panel.navigate`(화면 옮기기) | 패널이 부릅니다(서비스에는 옮길 패널이 없어 못 부름) |

## 앱 통로와 권한

패널(iframe)이 앱 통로로 부를 수 있는 것은 아래 표가 전부입니다. 이 밖의 메서드는 권한이 있어도 `method-unknown` 이고, 권한이 없는 메서드를 부르면 `permission-missing` 이 돌아옵니다.

| 권한 | 메서드 | 하는 일 |
|---|---|---|
| `service` | `service.call` · `service.list` | `{ name, params }` — 자기 서비스가 `expose` 한 메서드를 부릅니다 · 올라온 이름 목록 |
| (`service`) | `events.subscribe` | `{ events: [...] }` — 서비스가 보내는 `service.<이름>` 소식을 받습니다. 아래 [앱 소식 받기](#앱-소식-받기) |
| (없음) | `panel.fullscreen` | `{ on }` — 오른쪽 패널을 전체 화면으로. 이 탭이 보이는 탭이 아니거나 가운데 탭이면 `panel-hidden` |
| (없음) | `panel.notify` | `{ title, body?, level? }` — 앱 알림을 띄웁니다. 아래 [알림](#알림) |
| (없음) | `panel.navigate` | `{ page }` — `pages` 에 적힌 이름의 화면으로 바꿉니다. 아래 [화면 여러 장](#화면-여러-장--pages-베타) |
| (없음) | `settings.open` | 이 탭 위에 앱의 설정 폼을 띄우고, 닫히면 `{ saved }`. manifest `settings` 가 없으면 `no-settings` |
| `chat` | `chat.current` | 지금 보고 있는 대화 `{ conversationId, title }`, 없으면 `null`. 프로젝트가 없으면 `no-project` |
| `project` | `panel.args` | 파일 우클릭으로 열렸을 때 넘어온 `{ path }`, 없으면 `null` — 아래 [파일 우클릭으로 열기](#파일-우클릭으로-열기) |

서비스가 `host.call` 로 부르는 앱 기능과 그 권한입니다(패널은 부르지 못합니다). 권한은 서비스가 부르는 것까지 manifest `permissions` 에 적습니다.

| 권한 | 메서드 | 하는 일 |
|---|---|---|
| (없음) | `storage.get` · `set` · `delete` | 플러그인별 JSON 값 `{ key, value }`. 전체 64KB — 작은 상태용, 큰 캐시는 담지 않습니다. `project` 플러그인은 프로젝트마다 따로입니다. 쌓이는 기록은 `host.db`(api 2) |
| (없음) | `settings.summary` · `settings.check` | 자기 설정 칸 값 요약(비밀 값은 저장됐나만) · [연결 확인] |
| `project` | `project.info` · `readFile` · `listDir` · `findFiles` · `countFiles` · `fileInfo` · `openFile` · `pickPath` · `changedFiles` · `openTabs` · `exportFile` | 지금 프로젝트 안만 읽고, 파일을 앱의 미리보기로 엽니다. 경로는 프로젝트 기준 상대 경로 (`..` · 절대 경로 거절). `listDir` · `findFiles` · `countFiles` 는 숨김 항목(이름이 `.` 으로 시작)과 `node_modules` 를 빼고 보여 줍니다 |
| `projectWrite` | `project.writeFile` · `removeFile` | `writeFile` 은 프로젝트 안 파일 하나(20MB, 앱 · 엔진 설정 자리는 막힘), `removeFile` 은 `.litecode/<이름>.md` 하나만. 플러그인 산출물은 `.litecode/plugins/<자기 id>/` 아래에 둡니다(표준 29번) |
| `chat` | `chat.compose` · `exists` · `titles` · `open` · `current` · `composerState` | `{ text, send }` — 새 대화를 열어 입력창을 채우거나(`send: false`) 곧바로 보냅니다 |
| `secrets` | `secrets.set` · `delete` | 토큰 · 비밀번호를 OS 암호 저장소로 봉해 둡니다(서비스는 `secrets.get` 으로 읽지 못합니다) |
| `network` | `network.fetch`(`host.fetch`) · `connection` · `setConnection` | 앱(메인)이 대신 요청합니다. 권한이 있으면 사용자에게 따로 묻지 않고 어느 주소로든 나가며(앱 자신의 주소만 `address-reserved`), 기한 15초 · 응답 5MB |
| `usage` | `usage.summary` | 토큰 사용량 숫자만 (대화 글 · 제목 없음) |
| `llm` | `llm.ask` | 앱의 기본 모델에 한 번 묻고 답 글 `{ text }` 를 받습니다 — [서비스 플러그인 5-1](service-plugin.md#5-1-ai-에게-한-번-묻기--llmask) |
| `service` | `mcp.call` · `mcp.status` | 서비스가 올린 MCP 서버 — [MCP 플러그인](mcp-plugin.md) 가이드 |

그 밖의 권한 `microphone` · `identity` · `process` 는 서비스의 `host.microphone` · SSO(`network.fetch` 의 `auth: 'sso'`) · `host.process` 에 씁니다 — [서비스 플러그인 만들기](service-plugin.md).

> 권한은 필요한 것만 적으세요. 설치 카드에 그대로 보이고, 업데이트에서 권한이 늘면 사용자가 다시 허락해야 합니다.

### 알림

패널이 탭 밖의 사용자에게 알릴 일이 있으면(긴 작업이 끝남 · 실패 등) `panel.notify` 를 부릅니다. 권한은 필요 없습니다. (서비스도 `host.call('panel.notify', …)` 로 같은 알림을 띄웁니다.)

```js
await call('panel.notify', { title: '분석 끝', body: '느린 쿼리 3개를 찾았습니다', level: 'success' })
```

- `title` 필수, 앞뒤 빈칸을 뺀 글 1~80자 · `body` 선택, 300자까지 · `level` 은 `info`(기본) · `success` · `warning` · `error`.
- 앱이 그리는 토스트(플러그인 이름 + 제목 + 본문)로 뜨고, 누르면 그 플러그인 탭이 열립니다. 설정 › 기능의 "알림" 이 꺼져 있으면 뜨지 않습니다.
- 성공하면 결과는 `null` 입니다. 모양이 틀리면 `params-invalid`, 플러그인 하나가 60초에 5개를 넘기면 `notify-limit` 이 돌아옵니다. 진행률처럼 자주 바뀌는 것은 패널 안에 그리고, 알림은 끝난 일에만 씁니다.

### 앱 소식 받기

**패널에는 앱 소식이 오지 않습니다.** 앱에서 일이 생기면 서비스가 `ctx.on` 으로 받고(받을 소식은 `plugin.json` 의 `service.events` 에 적습니다), 패널이 알아야 하면 `host.panel.emit(이름, 값)` 으로 보냅니다. 패널은 그것을 `service.<이름>` 으로 구독합니다. 답장과 같은 길로 `{ litecode: 1, event, data }` 가 오고, 답장과 달리 `id` 가 없습니다.

```js
// 서비스 — ctx.on('project.filesChanged', ({ directory, paths }) => host.panel.emit('files', { paths }, { directory }))
addEventListener('message', ({ data }) => {
  if (data?.litecode !== 1 || !data.event) return          // 답장(id 있음)은 call() 이 받는다
  if (data.event === 'service.files') reload(data.data.paths)
})
await call('events.subscribe', { events: ['service.files'] })
```

- 부를 때마다 목록 **전체를 바꿉니다**. 빈 배열이면 그만 받습니다. 결과는 `{ events: [...] }` 입니다.
- `service.` 로 시작하지 않는 이름(앱 소식 이름 포함)은 `event-unknown`, 모양이 틀리면 `params-invalid`, `service` 권한이 없으면 `permission-missing` 이고, 하나라도 틀리면 기존 목록을 그대로 둡니다.
- 구독은 iframe 이 살아 있는 동안만입니다. 탭을 다시 열거나 다시 설치(개발 모드 포함)로 진입 HTML 을 다시 읽으면 목록이 비니, 패널이 시작할 때마다 구독합니다.
- `host.panel.emit` 은 자기 플러그인 패널에만 가고(`directory` 를 주면 그 프로젝트의 탭에만), 값은 JSON · 64KB 이하, 초당 20번을 넘으면 버려집니다.

서비스가 받을 수 있는 앱 소식입니다. 소식마다 권한이 필요합니다.

| 소식 | 필요한 권한 | `data` | 언제 |
|---|---|---|---|
| `chat.turnEnded` | `chat` | `{ directory?, conversationId, outcome }` — `done` · `failed` · `interrupted` | 대화에서 AI 턴이 끝날 때 |
| `chat.composerChanged` | `chat` | `{ directory?, conversationId \| null, hasText, hasAttachments, busy, blocked? }` — 글 내용은 없습니다 | 입력창의 보낼 수 있는 상태나 보는 대화가 바뀔 때(0.2초 묶음) |
| `project.filesChanged` | `project` | `{ directory?, paths, truncated? }` — 프로젝트 기준 상대 경로, 정렬, 최대 200개. 지워진 파일 · 폴더도 들어올 수 있으니 없는 경로(ENOENT)를 처리합니다 | AI 의 쓰기 · 고치기 도구, 셸 · 외부 편집기 · git · 플러그인 도구로 바뀐 것 모두(앱 0.2.9 부터 — 그 전 앱은 AI 의 쓰기 · 고치기 도구가 쓴 파일만), 0.5초씩 모아서. `.git` · `node_modules` 와 숨김 항목(이름이 `.` 으로 시작하는 파일 · 폴더, 그 아래 전부)은 빠지고, 많이 바뀌거나 놓친 바뀜이 있으면 `truncated` — 그때는 통째로 다시 읽습니다. 자기가 쓴 파일도 소식으로 돌아오니 받을 때마다 같은 파일을 다시 쓰지 않게 합니다 |
| `usage.changed` | `usage` | `{}` — 숫자는 `usage.summary` 로 읽습니다 | 사용량이 늘 때. 프로젝트를 모르는 소식이라 `scope: "app"` 서비스만 받습니다 |

- 대화 글과 파일 내용은 싣지 않습니다. 필요하면 서비스가 받은 경로로 `project.readFile` 을 부릅니다.

## 화면 여러 장 — pages (베타)

패널은 지금까지처럼 HTML 한 장(`entry`)으로 만들어도 됩니다. 화면이 여러 개 필요하면 `plugin.json` 에 `pages` 를 더합니다. **`pages` 를 적지 않으면 아무것도 달라지지 않습니다** — 한 장짜리 플러그인은 새 앱에서도 그대로 돕니다.

```json
{
  "litecode": "<이 기능이 들어간 앱 버전>",
  "entry": "index.html",
  "pages": { "home": "index.html", "settings": "ui/settings.html", "detail": "ui/detail.html" }
}
```

- `pages` 는 `이름 → manifest 기준 HTML 경로(.html · .htm)` 입니다. `entry` 는 그대로 필수이고 **첫 화면**입니다. 첫 화면으로 돌아오고 싶으면 위의 `home` 처럼 `entry` 도 이름을 붙여 적습니다.
- 이름은 글자로 시작하는 64자 안(글자 · 숫자 · `_` · `.` · `-`)이고, 화면은 **8개까지**, 장마다 **2MB 까지**입니다. 같은 폴더의 스크립트 · 스타일 · 이미지(`<script src>` 등)는 장마다 따로 읽고, 자산 한도(64개 · 하나 4MB · 합 32MB)도 장마다 따로 적용됩니다.
- 패널이 화면을 옮기려면 앱 통로로 `panel.navigate` 를 보냅니다. 권한은 필요 없고, 응답은 다른 호출과 같습니다.

  ```js
  await call('panel.navigate', { page: 'settings' })   // call() 은 위 앱 통로
  ```

  `<a href="settings.html">` 같은 링크는 이동하지 않고 막힙니다.
- **파일 경로를 줄 수 없습니다.** 패널은 `pages` 에 적힌 **이름**만 고릅니다. 목록에 없는 이름(경로를 적어도)은 `page-unknown`, `params` 모양이 틀리면 `params-invalid` 로 거절됩니다. 경로는 앱이 `plugin.json` 에서 꺼내 읽습니다.
- **화면을 옮기면 새 문서가 열립니다.** 패널 안의 변수 · 입력 중인 값 · 스크롤 · 타이머는 사라지고, `events.subscribe` 로 받던 소식은 새 화면에서 **다시 구독**해야 합니다(옛 화면의 늦은 구독 답은 버려집니다). `panel.args` 와 전체 화면 상태는 유지됩니다.
- **화면 사이에 넘길 값은 서비스(`service.call`)에 맡깁니다.** 패널은 격리된 상자 안이라 `sessionStorage` 를 쓸 수 없다고 보세요. 옮기면서 값을 넘기는 `params` 는 아직 없습니다.
- **화면을 못 열면 지금 화면이 그대로 남습니다.** 목록에 있는 이름이어도 파일을 읽지 못하면(플러그인이 꺼짐 · 파일이 바뀜 · 2MB 초과) `panel.navigate` 응답이 `ok: false` 와 `page-unreadable` 로 오고(다른 이동에 밀리면 `busy`), 앱이 탭 위에 "화면을 열 수 없어요" 한 줄을 띄웁니다. 첫 화면(`entry`)을 읽지 못하면 오류 문구와 [다시 시도] 버튼이 뜹니다.
- 앱 쪽 뒤로가기나 화면 목록은 아직 없습니다. 돌아가는 길은 패널이 직접 만듭니다(`panel.navigate` 로 `home` 같은 이름을 다시 부릅니다).
- **`pages` 를 쓰면 `litecode` 를 적습니다.** `pages` 를 모르는 옛 앱은 이 필드를 모르는 필드로 보고 설치를 거절합니다. 최상위 `litecode` 에 이 기능이 들어간 앱 최소 버전을 적으면 옛 앱은 "모르는 필드" 대신 "앱 버전이 낮다" 로 거절합니다.
- 설치할 때 `pages` 에 적은 파일이 zip 에 있고 `.html` 인지 봅니다(`page-missing` · `page-not-html` · `pages-invalid`). 서비스는 `panel.navigate` 를 부를 수 없습니다(옮길 패널이 없습니다).

## 가운데 탭에 두기

패널은 기본으로 오른쪽 패널의 `+` 메뉴에서 엽니다. 화면이 넓어야 하는 플러그인(보드 · 표 · 편집기)은 manifest 에 `"placement": "center"` 를 적어 **가운데 탭**에 둘 수 있습니다.

```json
"entry": "index.html",
"placement": "center"
```

- 값은 `"center"` 만 됩니다. 패널(`entry`)이 있는 플러그인만 쓸 수 있습니다. 어기면 설치 때 `placement-invalid` 로 거절됩니다.
- 가운데 탭 줄은 대화 / (추론 과정) / 가운데 플러그인들 순서입니다. 플러그인은 이름 순(같으면 id 순)이고, 그 프로젝트에서 켜진 것만 나옵니다. 긴 이름은 줄여 보이고, 마우스를 올리면 전체 이름이 보입니다.
- 가운데 플러그인은 오른쪽 패널의 `+` 메뉴에 나오지 않습니다.
- 그 탭을 고를 때만 화면을 그립니다. 다른 탭에 갔다 오면 iframe 을 새로 읽으니, 상태는 서비스에 두고 서비스 소식은 시작할 때마다 다시 구독합니다.
- 격리(iframe · CSP)와 앱 통로는 오른쪽 패널과 같습니다. 다만 `panel.fullscreen` 은 `panel-hidden` 이 돌아옵니다(이미 넓은 자리라서).
- 알림(`panel.notify`)을 누르거나 파일 우클릭(`fileActions`)으로 고르면 가운데 탭이 선택됩니다.
- 대화와 같이 쓰는 패널이면 `chat.current` 로 지금 대화를 읽습니다. 대화가 바뀌는 것을 따라가려면 서비스가 `chat.composerChanged`(`conversationId` 가 실립니다)를 받아 `host.panel.emit` 으로 알립니다 — 패널에 오는 앱 소식(`chat.currentChanged` 등)은 없습니다.

## 파일 우클릭으로 열기

파일 트리와 파일 탭의 우클릭 메뉴에 "이 플러그인으로 열기" 항목을 더할 수 있습니다. `.sql` 을 SQL 튜닝 패널로 여는 식입니다.

```json
"permissions": ["project"],
"fileActions": [{ "label": "SQL 튜닝으로 열기", "match": ["*.sql", "*Mapper.xml"] }]
```

- 오른쪽 패널(`entry`)이 있고 `project` 권한이 있는 플러그인만 쓸 수 있습니다. 항목은 3개까지, `label` 은 1~40자(앞뒤 빈칸은 다듬음), `match` 는 1~10개(패턴 하나 64자)이고, 항목에는 `label` · `match` 만 둡니다.
- 패턴은 경로가 아니라 **파일 이름**에 맞춥니다. `/` · `\` 는 쓸 수 없고 `*` · `?` 만 특별한 뜻이 있으며, 대소문자는 가리지 않습니다.
- 어기면 설치 때 `file-actions-invalid` 로 거절됩니다(`params.field` 가 `shape` · `label` · `match` · `entry` · `permission` 중 하나). 가운데 탭 플러그인(`placement: "center"`)도 쓸 수 있습니다.
- 메뉴에는 그 프로젝트에서 켜진 플러그인만 나옵니다. 맞는 항목이 3개까지면 "플러그인" 소제목 아래 바로, 4개부터는 앞의 2개와 "다른 플러그인으로 열기" 로 묶입니다. 파일 탭 메뉴는 프로젝트 안 파일만 해당합니다.
- 고르면 그 플러그인의 탭을 엽니다. 오른쪽 패널 플러그인은 오른쪽 패널 탭을(이미 열려 있으면 그 탭으로), 가운데 탭 플러그인은 그 가운데 탭을 고릅니다. 넘어온 파일은 어느 쪽이든 `panel.args` 로 읽습니다.

```js
// 막 열린 패널 — 시작할 때 한 번 읽는다
const args = await call('panel.args')            // { path } 또는 null
if (args) open(args.path)
```

- 값은 그 탭에 **마지막으로** 넘어온 것입니다. 이미 열린 탭이 파일 우클릭으로 다시 불려도 탭은 다시 읽히지 않고 소식(`panel.args` 이벤트)도 오지 않으니, 새 파일을 받아야 하는 패널은 `panel.args` 를 다시 부릅니다. 화면을 옮겨도(`panel.navigate`) 값은 남습니다.
- `path` 는 프로젝트 기준 상대 경로(`/` 구분)입니다. 내용은 넘어오지 않으니 서비스가 `project.readFile` 로 읽습니다.

## 설정 화면을 직접 그리기 — settings.html (베타)

manifest `settings` 칸(설치 2단계 · [고치기] 의 폼)은 앱이 그립니다. 배치를 바꾸고 싶으면 `plugin.json` 옆에 `settings.html` 을 두면 그 HTML 이 칸을 그립니다(manifest 필드는 더하지 않습니다). 패널과 같은 격리 iframe 이지만 부를 수 있는 것은 `settings.change` · `settings.check` · `settings.resize` 뿐이고(`service.call` 등은 `method-unknown`), 값은 앱이 `settings.init` 소식으로 줍니다 — 자세히는 [MCP 가이드](mcp-plugin.md)의 "설정 칸을 직접 그리려면".

## 정리

`plugin.json` · HTML · 서비스 한 파일로 패널 플러그인을 만들고, 패널은 `service.call` 로 묻고 서비스가 저장 · 프로젝트 읽기 · 대화 열기를 했습니다. 앱 기능이 필요 없는 순수 화면은 패널만으로 충분합니다. 앱 소식 · 쌓이는 상태가 필요하면 서비스를 더 키웁니다 — 실제 예는 [token-pet](https://github.com/kim-taehan/lite-harness-plugins/tree/main/plugins/token-pet)(서비스가 먹이를 쌓고 패널은 `service.call` · `service.update` 로 그립니다)입니다.

## 다음

- [서비스 플러그인 만들기](service-plugin.md) — 앱 소식 · 상태 · AI 도구를 서비스로
- [MCP 플러그인 만들기](mcp-plugin.md) — 오래 걸리는 일 · 비밀을 별도 프로세스로
- [서버로 내보내기](publish.md) — 메모장을 [플러그인 둘러보기] 에 올리기
