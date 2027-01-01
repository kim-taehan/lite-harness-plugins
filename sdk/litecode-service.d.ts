// 생성물 — 직접 고치지 않는다. 원본: desktop 의 shared/plugins/serviceApi.ts · serviceHostCore.ts · composerButton.ts · compose.ts · serviceHostFake.ts · serviceDb.ts · dbClient.ts · docQuery.ts · docStore.ts · docMemory.ts · docCall.ts, 만드는 곳: scripts/generate-plugin-sdk.mjs
// 설치형 서비스 번들(.mjs)을 쓸 때 가져다 쓰는 타입 — cordis 를 설치하지 않아도 된다. 번들은 `export default (host: ServiceHost) => class extends host.Service { … }` 모양이다.
// manifest(plugin.json)는 JSON 이라 이 파일이 못 본다 — plugin-service.schema.json 이 편집기에서 맞춰 주고, 앱은 설치 때 다시 검사한다.

/** 이 파일이 아는 호스트 API 버전 — manifest `service.api` 는 1 이상 이 값 이하의 정수. 2 부터 host.db 가 있다(옛 앱 api 1 의 host 에는 db 가 없다) */
export declare const SERVICE_API_LATEST: 2

/** manifest `service.inject` 와 ctx.get 에 쓸 수 있는 앱 서비스 키 */
export type ServiceInjectKey = 'projects' | 'usage'

/** manifest `service.events` 와 ctx.on 에 쓸 수 있는 소식 이름 — 패널 소식과 같은 이름 한 벌 */
export type ServiceEventName = 'chat.turnEnded' | 'project.filesChanged' | 'chat.composerChanged' | 'usage.changed'

/** 소식마다 서비스가 받는 값. 프로젝트별 서비스는 directory 가 늘 있다(프로젝트를 모르는 소식은 받지 못한다) — scope "app" 서비스는 프로젝트를 모를 수 있어 없을 수 있다 */
export interface ServiceEventMap {
  /** 앱 안의 이름 chat/turn-ended · 필요한 권한 chat · 켜진 프로젝트의 소식만 받는다 */
  'chat.turnEnded': { directory?: string; conversationId: string; outcome: 'done' | 'interrupted' | 'failed' }
  /** 앱 안의 이름 llm/tool-done (쓰기·고치기) + 폴더 감시 · 필요한 권한 project · 켜진 프로젝트의 소식만 받는다 */
  'project.filesChanged': { directory?: string; /** 프로젝트 기준 상대 경로(정렬, 최대 200개) — 지워진 파일 · 폴더일 수도 있다(읽기 전에 ENOENT 를 처리한다) */ paths: string[]; /** 상한을 넘었거나 OS 가 바뀜을 놓쳤다 — 필요하면 다시 읽는다 */ truncated?: boolean }
  /** 앱 안의 이름 입력창(화면) · 필요한 권한 chat · 켜진 프로젝트의 소식만 받는다 */
  'chat.composerChanged': { directory?: string; /** 그 프로젝트에서 지금 보는 대화 — 없으면(다른 프로젝트로 옮김 · 대화를 닫음 · 앱 창이 닫히거나 새로 고침) null */ conversationId: string | null; /** 입력창에 글이 있다 — 글 내용은 주지 않는다. 인용(quote)은 세지 않는다 */ hasText: boolean; /** 첨부가 있다 — 인용(quote)은 세지 않는다 */ hasAttachments: boolean; /** 도는 턴 · 대기열이 있다 */ busy: boolean; /** 보낼 수 없는 까닭(attention · no-model · read-only 순으로 하나) — 보낼 수 있으면 없다 */ blocked?: 'no-model' | 'read-only' | 'attention' }
  /** 앱 안의 이름 usage/changed · 필요한 권한 usage · 프로젝트 정보 없음 — manifest scope "app" 서비스만 받는다 */
  'usage.changed': {}
}

/** host.call 로 부를 수 있는 앱 호출 표의 메서드 — 패널이 쓰는 이름과 같고, 권한은 manifest permissions 로 패널과 같게 검사한다 */
export type ServiceCallMethod = 'storage.get' | 'storage.set' | 'storage.delete' | 'secrets.set' | 'secrets.delete' | 'network.fetch' | 'network.connection' | 'network.setConnection' | 'sso.token' | 'sso.reauth' | 'sso.status' | 'project.info' | 'project.readFile' | 'project.openFile' | 'project.openTabs' | 'project.pickPath' | 'project.changedFiles' | 'project.listDir' | 'project.findFiles' | 'project.countFiles' | 'project.fileInfo' | 'project.writeFile' | 'project.removeFile' | 'project.exportFile' | 'settings.summary' | 'settings.check' | 'chat.compose' | 'chat.open' | 'chat.current' | 'chat.composerState' | 'chat.exists' | 'chat.titles' | 'mcp.call' | 'mcp.status' | 'usage.summary' | 'panel.notify' | 'panel.fullscreen' | 'panel.open' | 'settings.open' | 'llm.ask' | 'db.get' | 'db.set' | 'db.delete' | 'db.list' | 'db.query' | 'db.batch' | 'db.usage'

/** host.call 이 던지는 오류 — code 는 패널 통로와 같은 오류 코드(permission-missing · not-on · no-project · method-unknown · no-window · address-reserved …) */
export interface ServiceCallError extends Error {
  readonly code: string
}

/** inject 한 앱 서비스의 좁힌 모양 */
export interface ServiceInjectMap {
  projects: { folders(): Promise<string[]>; ownerOf(directory: string): Promise<{ path: string } | undefined> }
  usage: { summary(): unknown }
}

export interface ServiceLogger {
  (name: string): ServiceLogger
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
  debug(...args: unknown[]): void
}

/** 번들이 받는 ctx — 이 밖(root · emit · 선언 안 한 서비스 …)은 없다 */
export interface ServiceContext {
  /** 선언한(manifest service.events) 소식만 — 돌려준 함수로 그만 받는다. 선언 밖 이름은 던진다(서비스가 올라가지 않는다) */
  on<K extends ServiceEventName>(name: K, handler: (data: ServiceEventMap[K]) => unknown): () => void
  /** 선언한(manifest service.inject) 서비스만 */
  get<K extends ServiceInjectKey>(key: K): ServiceInjectMap[K] | undefined
  /** 서비스가 내려갈 때 부르는 정리 함수를 돌려주는 곳 — `ctx.effect(() => () => clearInterval(timer))` */
  effect(setup: () => (() => unknown) | void): unknown
  logger: ServiceLogger
  readonly projects?: ServiceInjectMap['projects']
  readonly usage?: ServiceInjectMap['usage']
}

/** 부른 쪽이 알려 주는 것 — 패널이 부르면 그 프로젝트 폴더. 모르면 없다 */
export interface ExposedCall {
  directory?: string
}
export type ExposedMethod = (params: unknown, call: ExposedCall) => unknown

/** 서비스 바탕 클래스 — host.Service */
export declare class ServiceBase {
  constructor(ctx: ServiceContext)
  readonly ctx: ServiceContext
  /** 쓸 앱 서비스 키 — manifest 의 service.inject 와 같게. `static inject = ['projects'] as const` */
  static inject?: readonly ServiceInjectKey[]
  /** 패널이 service.call 로 부를 수 있는 메서드를 낸다 — 서비스가 내려가면 같이 사라진다 */
  expose(name: string, fn: ExposedMethod): void
  /** 선택: 그 프로젝트에서 켜졌다. 돌려준 함수를 꺼질 때(서비스가 내려갈 때도) 부른다. scope: "app" 서비스에는 불리지 않는다 */
  projectOn?(directory: string): (() => void) | void
}

/** 번들이 받는 host */
export interface ServiceHost {
  Service: typeof ServiceBase
  id: string
  /** 플러그인 설치 폴더의 절대 경로(읽기 전용) — 자기 폴더의 파일(wasm · 스킬 폴더 · 실행 파일)을 경로로 올릴 때 */
  readonly dir: string
  /** 문법(파일 개요)을 올린다 — scope: "app" 서비스만(아니면 던진다). 서비스가 내려가면 걷힌다. 앱에 든 언어의 확장자는 가져가지 못하고, 같은 서비스에서 id 가 겹치면 던진다 */
  grammars: { register(grammar: ServiceGrammar): () => void }
  /** 그 프로젝트에서 이 서비스가 켜졌나 — scope: "app" 이면 늘 true */
  enabledIn(directory: string): Promise<boolean>
  /** 지금 켜진 프로젝트 폴더 목록 */
  projects(): Promise<string[]>
  /** 그 프로젝트의 설정 칸 값 — 비밀 값은 주지 않는다 */
  settings(directory?: string): Promise<Record<string, unknown>>
  /** 언어 팩(번역 글)을 앱에 올린다 — scope: "app" 서비스만(아니면 던진다). 서비스가 내려가면 걷힌다. 내장 사전에 없는 키 · 너무 긴 값은 앱이 말없이 버린다 */
  locale: { register(pack: { language: string; label: string; messages: Record<string, string>; version?: string }): () => void }
  /** 스킬(.md 지침)을 올린다 — content 는 frontmatter(name 이 name 과 같고 description 이 있는)를 가진 SKILL.md 글, path 는 플러그인 폴더 기준 .md, dir 은 플러그인 폴더 기준 스킬 폴더(SKILL.md 필수 — references/ 같은 딸린 파일도 통째로 놓인다, 폴더 밖 · 링크 · 너무 큰 파일 · 너무 많은 파일은 던진다). 이름은 소문자·숫자·- (2~41자). 같은 서비스에서 이름이 겹치거나 틀리면 던진다.
   *  서비스가 켜지지 않은 프로젝트의 턴에서는 숨고, 서비스가 내려가면 걷힌다 */
  skills: {
    register(skill: { name: string } & ({ content: string } | { path: string } | { dir: string })): () => void
    /** 이 서비스가 register({ dir }) 로 올린 폴더형 스킬에 사용자 문서를 얹고(references/guide.md 같은 하위 .md 경로, 2~4단) 읽고 지운다. 얹은 파일은 앱이 플러그인 자료 폴더에 두어 플러그인 업데이트 · 서비스 재시작 · 껐다 켬에도 남고, 스킬 폴더의 같은 경로 위에 놓인다. SKILL.md 는 못 바꾼다.
     *  읽기는 얹은 글이 먼저, 없으면 스킬 폴더에 든 원래 파일, 둘 다 없으면 undefined. 쓰기 · 지우기: scope "project" 서비스는 options.directory 가 있고 그 프로젝트에서 켜져 있어야 한다(아니면 not-on). 글은 비어 있지 않고 512KB 이하, 파일은 2000개까지.
     *  폴더형이 아닌 스킬 · 틀린 경로는 ServiceCallError params-invalid, 너무 크면 file-too-large, 너무 많으면 storage-full */
    readFile(skill: string, relativePath: string): Promise<string | undefined>
    writeFile(skill: string, relativePath: string, content: string, options?: { directory?: string }): Promise<void>
    deleteFile(skill: string, relativePath: string, options?: { directory?: string }): Promise<void>
  }
  /** 에이전트(.md)를 올린다 — 모양은 skills 와 같고 frontmatter 는 사용자 에이전트(.litecode/agents)와 같은 형식(name 이 같아야 한다). 같은 이름이면 사용자·프로젝트 에이전트가 이긴다.
   *  서비스가 켜지지 않은 프로젝트에서는 막히고, 서비스가 내려가면 걷힌다 */
  agents: { register(agent: { name: string } & ({ content: string } | { path: string })): () => void }
  /** 언어 서버를 올린다 — 모양 · 검사는 앱의 언어 서버 선언 기준(command 는 플러그인 폴더 기준). 서비스가 켜지지 않은 프로젝트에서는 띄우지 않고, 내려가면 걷힌다. 같은 서비스에서 languageId · 확장자가 겹치면 던진다 */
  lsp: {
    register(server: { languageId: string; extensions: string[]; command: string; args?: string[]; env?: Record<string, string>; initializationOptions?: unknown; settings?: unknown; idleMs?: number }): () => void
  }
  /** 앱의 호출 표를 그대로 부른다 — 성공하면 값, 실패하면 ServiceCallError. 프로젝트별(scope "project") 서비스는 directory 가 있어야 하고 그 프로젝트에서 켜져 있어야 한다(아니면 not-on).
   *  chat.compose · chat.open · project.openFile · panel.fullscreen · panel.open · settings.open 은 그 프로젝트의 창이 해 주고(창이 없거나 보이는 그 플러그인 탭이 없으면 no-window), chat.current · chat.composerState · project.openTabs 는 창이 값을 돌려준다(chat.composerState 는 입력창 글 내용 없이 있다·없다만 — 모양은 소식 chat.composerChanged 와 같다).
   *  chat.compose 는 새 대화를 연다. { target: 'current', insert: 'cursor' } 면 지금 보는 대화 입력창의 커서 자리에 끼워 넣고, { target: 'current', send: true } 면 그 글만 지금 대화로 보낸다(입력창의 글 · 첨부는 그대로, 답이 오는 중이면 그 턴에 끼워 넣는다).
   *  target 'current' 는 사용자가 이 플러그인의 입력창 버튼을 눌러 그 action 이 도는 동안(누른 뒤 30초까지) · 이 플러그인이 마이크를 연 동안과 닫힌 뒤 30초만 된다(판정은 플러그인 단위, 아니면 not-allowed). 못 하면 no-conversation · read-only · not-ready(send 인데 모델이 없거나 승인 · 질문 카드 — 글은 입력창에 남는다).
   *  panel.open 은 자기 탭을 오른쪽 패널에 열거나 앞으로 가져온다(권한 없이) — 사용자가 설정 > 플러그인에서 끄면 panel-open-off, 10초 안에 또 부르면 panel-open-limit. 입력 중이면 포커스는 그대로 둔다.
   *  sso.token { fresh? } 는 { token, expiresIn } — SSO 로그인 계정의 IdP 토큰(identity 권한, 서비스 전용). 헤더 등에 직접 넣어 host.fetch 로 보낸다. 받아 둔 것을 다시 주고, 업무 서버가 401 이면 { fresh: true } 로 새로 받는다.
   *  못 받으면 sso-not-logged-in(SSO 로그인 계정이 없다) · sso-not-sso-login(로그인은 돼 있지만 SSO 로 받은 키가 아니다 — 사용자에게 SSO 로 다시 로그인하라고 안내) · sso-reauth-required(다시 연결이 필요하다 — 앱이 알림을 띄운다) · sso-unavailable(게이트웨이에 못 닿았다). 토큰은 저장소 · 로그 · 패널 소식에 싣지 않는다.
   *  sso.reauth 는 앱 알림의 [다시 연결]처럼 브라우저로 SSO 다시 연결 화면을 연다(true, identity 권한) — 그 플러그인의 입력창 버튼 action 이 도는 동안(누른 뒤 30초까지)이나 패널에서 사용자가 누른 service.call 뒤 30초만(아니면 not-allowed). 누름 한 번에 브라우저 한 번 — 다시 연결이 이미 도는 중이면 새로 열지 않고 true. 계정이 없으면 sso-not-logged-in.
   *  sso.status 는 { loggedIn, reauthNeeded } — 다시 연결이 끝났는지 다시 묻는다. 토큰·로그인 키는 싣지 않는다.
   *  빠진 것: panel.args · panel.navigate(패널이 화면을 옮기는 것) · events.subscribe(ctx.on 을 쓴다) · service.call · service.list */
  call(method: ServiceCallMethod, params?: unknown, options?: { directory?: string }): Promise<unknown>
  /** 자기 패널(같은 플러그인)에 소식을 밀어 보낸다 — 이름은 `service.<name>` 이 되고, 패널은 `events.subscribe(['service.<name>'])`(service 권한)로 받는다.
   *  directory 를 주면 그 프로젝트의 패널에만. 값은 JSON 으로 오가는 것만(아니면 던진다) · 64KB 이하(넘으면 던진다) · 초당 20번(넘으면 말없이 버린다). 이름은 글자로 시작하는 64자 이하(글자 · 숫자 · _ . -) */
  panel: { emit(name: string, data: unknown, options?: { directory?: string }): void }
  /** 바깥으로 요청하는 안내된 길 — host.call('network.fetch') 를 Response 로 감쌌다: manifest 의 network 권한이 있으면 사용자 허용 없이 어느 주소로든 나간다 — 어디로 보낼지는 플러그인 책임이다(앱 자신의 주소만 address-reserved 로 거절). GET · POST(글 본문), 헤더는 content-type 만. 프로젝트별(scope "project") 서비스는 host.call 처럼 init.directory 가 필요하다.
   *  SSO 로그인 계정으로 부르려면 host.call('sso.token') 으로 받은 토큰을 headers 에 직접 넣는다(옛 init.auth 'sso' 는 없앴다 — 주면 params-invalid).
   *  직접 fetch · WebSocket · node:http · https · http2 · net · tls · dns · dgram 은 설치 검사가 거절한다(글자 점검이라 완전하지 않다 — 서비스는 앱과 같은 프로세스라 최종 강제는 해시 고정 · 동의 · 리뷰 몫) */
  fetch(url: string | URL, init?: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; directory?: string }): Promise<Response>
  /** 문서 저장소(컬렉션 + JSON 문서) — 이력 · 요약 · 상태를 목록 · 조건 조회로 두고 지운다(베타, api 2). 권한은 없다(storage 와 같은 급) — 플러그인마다 따로이고, 프로젝트별(scope "project") 서비스는 프로젝트마다 따로라 options.directory 가 있어야 한다(없으면 not-on).
   *  옛 앱(service.api 1 까지만 아는 앱)의 host 에는 없다 — `host.db` 가 있나 보고 파일 같은 대체 길로 물러날 수 있다. 데이터는 "다시 만들 수 있는 색인 · 이력 · 상태" 로 둔다(저장소 파일이 깨지면 앱이 옆으로 치우고 빈 채로 시작한다). 한도: 문서 하나 256KB · 컬렉션 20개(플러그인·프로젝트당) · 컬렉션당 문서 50,000개 · 플러그인 총 200MB(모든 프로젝트 몫의 합). 넘으면 ServiceCallError(doc-too-big · collection-limit · collection-full · db-full), 모양이 틀리면 params-invalid */
  db?: ServiceDbApi
  /** AI 도구를 앱에 올린다 — 이름은 AI 에 `<플러그인 id>_<이름>` 으로 보이고, 그 프로젝트에서 서비스가 켜진 때만 보인다. 이름이 겹치거나 모양이 틀리면 던진다. 서비스가 내려가면 걷힌다 */
  tools: { register(tool: ServiceTool): () => void }
  /** 별도 프로세스 MCP 서버를 선언한다 — 설치 폴더 기준 실행 파일 규칙(자리표시). 플러그인에 서버는 하나. 오래 걸리는 일 · 비밀을 서비스 밖에서 돌릴 때 쓴다. 서비스가 내려가면 걷힌다 */
  mcp: { register(server: ServiceMcpServer): () => void }
  /** 입력창 버튼 자리에 자기 아이콘 버튼을 올린다 — 도구 줄에 설치 순서대로 3개까지 보이고 나머지는 ⋯ 메뉴. 사용자가 누르면 action(이 서비스가 expose 한 메서드)을 `ExposedCall.directory` = 그 대화의 프로젝트 폴더로 부른다.
   *  프로젝트별(scope "project") 서비스의 버튼은 그 프로젝트에서 켜졌을 때만 보인다. 서비스가 내려가면 걷힌다. 새 권한은 없다. 옛 앱의 host 에는 없다 — `host.composer` 가 있나 본다 */
  composer?: ServiceComposerApi
  /** 마이크 소리를 받는다 — manifest permissions 에 microphone 이 있어야 한다(설치 때 사용자가 동의). 옛 앱의 host 에는 없다 — `host.microphone` 이 있나 본다 */
  microphone?: ServiceMicrophoneApi
  /** 플러그인 폴더 안 스크립트를 앱 밖 별도 프로세스로 띄운다 — manifest permissions 에 process 가 있어야 한다(설치 때 사용자가 동의). 옛 앱의 host 에는 없다 — `host.process` 가 있나 본다 */
  process?: ServiceProcessApi
}

/** host.process — 무거운 일(네이티브 추론 등)을 앱 밖 프로세스에서 돌린다. 그 프로세스가 죽어도 앱은 그대로다 */
export interface ServiceProcessApi {
  /** script(플러그인 폴더 기준 경로 또는 그 안의 절대 경로)를 앱의 Node 로 띄운다(Electron utilityProcess — 스크립트 안에서는 `process.parentPort` 로 주고받는다).
   *  **플러그인당 동시에 2개** — 넘으면 process-limit. 스크립트는 폴더 안 일반 파일만(밖 · 링크 · 없는 파일은 path-unsafe), 서비스 번들과 같은 바깥 요청 흔적 점검을 fork 할 때 거친다(걸리면 process-network-direct — host.fetch 를 쓴다). 점검은 그 스크립트 파일 하나만 보고, 그 스크립트가 불러오는(import · require) 파일은 보지 않는다 — 한 파일로 묶어 두면 모두 점검된다.
   *  못 띄우면 ServiceCallError: permission-missing(process 권한 없음) · params-invalid · path-unsafe · file-too-large · process-limit · process-network-direct · process-failed.
   *  서비스가 내려가면(끄기 · 지우기 · 업데이트) 앱이 모두 끈다. 죽으면 onExit 가 불릴 뿐 앱은 그대로 — 다시 띄울지는 서비스가 정한다 */
  fork(script: string, options?: { args?: string[] }): Promise<ServiceProcess>
}

/** host.process.fork 가 돌려준 프로세스 */
export interface ServiceProcess {
  /** 메시지를 보낸다 — 구조화 복제 값(Float32Array 포함). 끝난 뒤에는 아무것도 안 한다 */
  post(message: unknown): void
  /** 프로세스가 보낸 메시지를 받는다 */
  onMessage(handler: (message: unknown) => void): void
  /** 끝나면(스스로 · kill · 죽음 · 서비스가 내려감) 종료 코드로 한 번 부른다 */
  onExit(handler: (code: number) => void): void
  /** 끈다 — 이미 끝났으면 아무것도 안 한다 */
  kill(): void
}

/** host.microphone 의 onClose 가 받는 닫힌 까닭 — stopped(이 서비스의 stop) · user(녹음 중 표시의 [멈추기]) · hidden(창이 숨음 · 최소화 · 닫힘) · locked(화면 잠금 · 잠자기 · 앱 잠금) ·
 *  device(장치가 뽑힘 · OS 가 끊음) · project-off(마이크를 연 프로젝트에서 꺼짐). tail 은 닫히기 직전 남은 소리 조각(onChunk 로 가지 않은 것, 없으면 길이 0) */
export type MicrophoneCloseReason = 'stopped' | 'user' | 'hidden' | 'locked' | 'device' | 'project-off'

/** host.microphone — 녹음은 앱(대화 창)이 하고 소리 조각을 서비스에 넘긴다. 열린 동안 앱이 창 위쪽에 "‹이름›이 마이크를 쓰는 중 [멈추기]" 를, 입력창 버튼에 빨간 점을 붙인다 — 플러그인은 지울 수 없다 */
export interface ServiceMicrophoneApi {
  /** 마이크를 연다 — 열리면 끝나고, 그 뒤 onChunk 가 0.1초마다 16kHz 1채널 float(-1..1) 조각(보통 1600표본)을 받는다.
   *  **한 번에 하나** — 앱 전체에 마이크는 하나라서, 이미 열려 있으면(이 플러그인 · 다른 플러그인) microphone-busy 로 던진다.
   *  프로젝트별(scope "project") 서비스는 options.directory 에 켜진 프로젝트 폴더를 준다(아니면 not-on).
   *  못 열면 ServiceCallError: permission-missing(microphone 권한 없음) · microphone-hidden(앱 창이 숨었거나 최소화됨 — 사용자가 녹음 중 표시를 볼 수 없다) · microphone-denied(OS · 앱 마이크 사용이 막힘) · microphone-missing(마이크 없음) · microphone-busy · microphone-failed · no-window(녹음할 대화 창이 없음). 사용자에게는 앱이 마이크 오류 문구로 알린다.
   *  stop · 서비스가 내려감(끄기 · 지우기 · 다시 설치) · 마이크를 연 프로젝트에서 꺼짐 · 사용자가 녹음 중 표시의 [멈추기] · 창이 숨음 · 최소화 · 닫힘 · 화면 잠금 · 잠자기 · 앱 잠금 · 장치가 뽑힘에 바로 닫힌다 — 그 뒤로 조각이 오지 않는다. 다시 열려면 start 를 다시 부른다.
   *  닫히면 options.onClose 가 한 번 불린다(까닭 · 남은 조각) — 서비스가 내려가며 닫힐 때와 열리지 못한 start 에는 부르지 않는다. 옛 앱은 onClose 를 부르지 않는다 */
  start(onChunk: (samples: Float32Array) => void, options?: { directory?: string; onClose?: (reason: MicrophoneCloseReason, tail: Float32Array) => void }): Promise<void>
  /** 닫는다 — 열려 있지 않으면 아무것도 안 한다. 여는 중에 부르면 start 가 microphone-failed 로 끝난다. 열려 있었으면 onClose 가 'stopped' 와 남은 조각으로 불린다(창이 남은 소리를 넘긴 뒤라 조금 늦다) */
  stop(): void
}

/** host.composer */
export interface ServiceComposerApi {
  /** 올린다 — 돌려준 함수로 걷는다. id 가 이 서비스 안에서 겹치거나 모양이 틀리거나 아이콘이 폴더 밖 · 링크 · 64KB 초과면 던진다 */
  register(button: ServiceComposerButton): () => void
  /** 준 것만 바꾼다 — active 는 눌림 · 켜짐 표시(예: 녹음 중). 없는 id 면 던진다 */
  update(id: string, change: { title?: string; active?: boolean; icon?: string; live?: ServiceComposerLive | null }): void
}

/** 버튼이 하는 일의 중간 글 — 입력창 위에 실시간으로 보인다(초안에는 들어가지 않는다). 버튼이 켜진(active) 동안만 보이고, null 이거나 버튼을 끄면 지워진다. 옛 앱은 무시한다 */
export interface ServiceComposerLive {
  /** 확정된 글 — 본문 색. 2000자를 넘으면 끝만 남는다(tentative 도 같다) */
  text: string
  /** 아직 통째로 바뀔 수 있는 글 — 확정된 글 뒤에 빈칸 하나를 두고 흐리게 */
  tentative?: string
  /** 이 프로젝트 폴더의 대화에서만 보인다. 없으면 버튼이 보이는 모든 대화(프로젝트별 서비스도 다른 프로젝트에 보인다) */
  directory?: string
}

/** host.composer.register 에 주는 버튼 */
export interface ServiceComposerButton {
  /** 이 서비스 안에서 겹치지 않는 짧은 이름 — 글자 · 숫자 · `-` · `_`, 40자 이하 */
  id: string
  /** 플러그인 설치 폴더 기준 .svg 경로 — 모양만 쓰고 색은 앱이 칠한다(CSS mask: 채운 곳을 앱 글자색으로, 다크 모드 · 눌림 색을 따른다). SVG 안 스크립트 · 바깥 주소는 돌지 않는다 */
  icon: string
  /** 툴팁 — 80자 이하 */
  title: string
  /** 누르면 부를 이 서비스의 expose 메서드 이름 — params 는 null */
  action: string
}

/** host.db — 컬렉션 이름은 `[A-Za-z0-9_.-]` 64자 이하, 문서 id 는 같은 글자 128자 이하, 문서는 JSON 객체. 컬렉션은 문서를 처음 쓸 때 생기고 문서가 없어지면 사라진다 */
export interface ServiceDbApi {
  /** 없으면 null */
  get(collection: string, id: string, options?: ServiceDbOptions): Promise<Record<string, unknown> | null>
  /** 같은 id 가 있으면 통째로 바꾼다 */
  set(collection: string, id: string, doc: Record<string, unknown>, options?: ServiceDbOptions): Promise<void>
  /** 없는 문서를 지워도 오류가 아니다 */
  delete(collection: string, id: string, options?: ServiceDbOptions): Promise<void>
  /** id 순 목록(기본키 색인이라 문서가 많아도 빠르다) — 더 있으면 cursor 가 온다. cursor 는 "마지막으로 본 값 뒤"에서 이어 읽는 뜻 모를 글이다(건너뛰기가 아니라서 쪽마다 느려지지 않는다) */
  list(collection: string, params?: { limit?: number; cursor?: string }, options?: ServiceDbOptions): Promise<ServiceDbPage>
  /** 조건(모두 AND) · 정렬 1개 · limit · cursor. 정렬이 없으면 id 순. 조건이나 정렬을 주면 그 컬렉션을 훑는다 — 색인 선언이 없어 컬렉션 크기에 비례해 느려진다(README 의 "느려지는 때") */
  query(collection: string, params: ServiceDbQuery, options?: ServiceDbOptions): Promise<ServiceDbPage>
  /** 연산 최대 50개를 한꺼번에 — 원자적이다: 하나라도 한도에 걸리거나 틀리면 아무것도 안 된다 */
  batch(ops: ServiceDbOp[], options?: ServiceDbOptions): Promise<void>
  /** 지금 쓴 양과 한도 — db-full 이 나기 전에 스스로 오래된 것을 지울 때 본다 */
  usage(options?: ServiceDbOptions): Promise<ServiceDbUsage>
}
export interface ServiceDbOptions {
  /** 프로젝트별 서비스가 볼 프로젝트 폴더(host.call 과 같다) */
  directory?: string
}
export type ServiceDbOp = { op: 'set'; collection: string; id: string; doc: Record<string, unknown> } | { op: 'delete'; collection: string; id: string }
export interface ServiceDbCondition {
  /** 점 경로(`meta.size`) — 깊이 5까지, 마디는 글자나 _ 로 시작하는 글자·숫자·_ */
  field: string
  /** 글은 코드 포인트 순, 숫자는 크기로 비교한다. 참거짓은 = != in 만. 필드가 없거나 값의 종류가 다르면 어떤 조건에도 맞지 않는다(!= 도). 부분 일치(contains)는 없다 */
  op: '=' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'prefix'
  /** in 은 같은 종류 값의 배열(최대 100개), prefix 는 글 */
  value: string | number | boolean | (string | number | boolean)[]
}
export interface ServiceDbQuery {
  /** 최대 10개, 모두 맞아야 한다 */
  where?: ServiceDbCondition[]
  /** 값이 없는 문서가 먼저(오름차순), 그다음 숫자 · 참거짓, 글 순 — 같으면 id 순 */
  orderBy?: { field: string; dir?: 'asc' | 'desc' }
  /** 기본 50, 최대 200 */
  limit?: number
  cursor?: string
}
export interface ServiceDbPage {
  docs: { id: string; doc: Record<string, unknown> }[]
  /** 더 있을 때만 — 다음 쪽을 받을 때 그대로 넘긴다 */
  cursor?: string
}
export interface ServiceDbUsage {
  /** 이 플러그인 전체(모든 프로젝트 몫의 합) 문서 바이트 */
  bytes: number
  /** 이 프로젝트 몫(앱 전체 서비스는 전체)의 문서 수 · 컬렉션 수 */
  docs: number
  collections: number
  limits: { docBytes: number; collections: number; docsPerCollection: number; totalBytes: number; pageDefault: number; pageMax: number; batchOps: number; conditions: number; inValues: number }
}

/** host.grammars.register 에 주는 문법 — 파일 개요가 이 확장자를 읽는다 */
export interface ServiceGrammar {
  /** 서비스 안에서 겹치지 않는 언어 id — 소문자·숫자·- */
  id: string
  /** 사람이 읽는 언어 이름 */
  label: string
  /** 소문자 확장자(점 없이) — 앱에 든 언어의 확장자는 못 쓴다 */
  extensions: string[]
  /** 플러그인 폴더 기준 wasm 경로, 또는 wasm 바이트(번들에 넣은 경우) */
  wasm: string | Uint8Array
  /** 정의 노드 이름 → 개요 종류 또는 조건 칸 */
  definitions: Record<string, unknown>
}

/** host.tools.register 에 주는 AI 도구 */
export interface ServiceTool {
  /** 소문자·숫자·`-`·`_`, 첫 글자 소문자, 40자 이하 */
  name: string
  /** 모델이 읽는 설명 — 영어 */
  description: string
  /** JSON Schema — `type: "object"` */
  inputSchema: Record<string, unknown>
  /** 돌려준 글이 모델에게 간다. 던지면 그 메시지가 실패로 간다 */
  run(args: Record<string, unknown>, call: ServiceToolCall): string | Promise<string>
}

/** 도구를 부른 곳 */
export interface ServiceToolCall {
  /** 부른 프로젝트 폴더 */
  directory: string
  /** 부른 대화(알 수 있을 때만) */
  conversation?: string
}

/** host.mcp.register 에 주는 선언 */
export interface ServiceMcpServer {
  /** 설치 폴더 기준 실행 파일 */
  command: string
  /** 자리표시: ${extensionDir} · ${dataDir} · ${projectDataDir} */
  args?: string[]
  /** 자리표시: 위 셋에 ${storage:<키>} · ${secret:<키>} 까지 */
  env?: Record<string, string>
  /** 이 시간(ms) 호출이 없으면 서버를 내린다 — 기본 10분 */
  idleMs?: number
  /** 도구 호출 기한(ms) — 기본 5분 */
  timeoutMs?: number
  /** 패널만 부르는 도구 이름 — AI 에는 안 보인다 */
  panelTools?: string[]
  /** 'server': 플러그인 id 이름의 MCP 서버로 따로 붙인다 */
  attach?: 'litecode' | 'server'
}

/** 번들 진입점 — `export default (host) => class extends host.Service { … }` */
export type ServiceBundle = (host: ServiceHost) => new (ctx: ServiceContext) => ServiceBase
