// 생성물 — 직접 고치지 않는다. 원본: desktop 의 shared/plugins/serviceApi.ts · serviceHostCore.ts · composerButton.ts · compose.ts · serviceHostFake.ts · serviceDb.ts · dbClient.ts · docQuery.ts · docStore.ts · docMemory.ts · docCall.ts, 만드는 곳: scripts/generate-plugin-sdk.mjs
import type { ExposedCall, MicrophoneCloseReason, ServiceBase, ServiceComposerButton, ServiceComposerLive, ServiceGrammar, ServiceCallMethod, ServiceContext, ServiceDbUsage, ServiceEventMap, ServiceEventName, ServiceHost, ServiceInjectKey, ServiceMcpServer, ServiceToolCall } from './litecode-service.js'

export interface FakeHostOptions {
  /** 기본 'project' — manifest scope 와 같다 */
  scope?: 'app' | 'project'
  /** manifest 의 service.events */
  events?: readonly ServiceEventName[]
  /** manifest 의 service.inject */
  inject?: readonly ServiceInjectKey[]
  /** inject 한 앱 서비스를 흉내 낸 값 */
  services?: Partial<Record<ServiceInjectKey, unknown>>
  /** host.settings 가 돌려줄 값 */
  settings?: Record<string, unknown>
  /** host.call 이 메서드별로 돌려줄 값 — 앞문(허용 목록 · scope 의 not-on)은 진짜 호스트와 같고, 여기 없는 허용 메서드는 io-failed 로 던진다 */
  calls?: Partial<Record<ServiceCallMethod, (params: unknown, options: { directory?: string }) => unknown>>
  /** host.db 의 한도를 줄여 시험한다(예: totalBytes 를 작게 해 db-full 을 만든다) — 기본은 진짜 앱의 한도 */
  dbLimits?: Partial<ServiceDbUsage['limits']>
  id?: string
  /** host.microphone.start 가 이 코드로 실패한다 — 안 주면 열린다 */
  microphoneError?: 'microphone-denied' | 'microphone-missing' | 'microphone-busy' | 'microphone-failed' | 'permission-missing' | 'no-window'
  /** host.fetch(url, { auth: 'sso' }) 가 이 코드로 실패한다 — 안 주면 calls['network.fetch'] 가 받는다(가짜 host 는 토큰을 붙이지 않는다) */
  ssoError?: 'sso-not-logged-in' | 'sso-reauth-required' | 'sso-unavailable'
  /** host.dir 이 돌려줄 플러그인 설치 폴더 경로 — 기본 '/fake/plugin' (시험용 폴더로) */
  dir?: string
}

export interface FakeHost {
  host: ServiceHost
  ctx: ServiceContext
  /** 번들의 기본 내보내기로 서비스를 만든다 */
  mount(factory: (host: ServiceHost) => new (ctx: ServiceContext) => ServiceBase): ServiceBase
  /** 그 프로젝트에서 켜졌다 — projectOn 을 부른다(scope: "app" 은 안 부른다) */
  enableProject(directory: string): void
  /** 꺼졌다 — projectOn 이 돌려준 해제 함수를 부른다 */
  disableProject(directory: string): void
  /** projectOn 을 불러 둔 프로젝트 */
  projectsOn(): string[]
  /** 앱이 소식을 냈다 — 받기로 선언한 서비스에, 켜진 프로젝트 것만 준다 */
  emit<K extends ServiceEventName>(name: K, payload?: Partial<ServiceEventMap[K]> & { directory?: string }): Promise<void>
  /** 패널의 service.call 처럼 expose 한 메서드를 부른다 — 결과는 JSON 으로 오간 값(undefined 는 null) */
  call(name: string, params?: unknown, call?: ExposedCall): Promise<unknown>
  names(): string[]
  /** host.panel.emit 으로 밀어 보낸 소식 — 값은 JSON 으로 복사된 것, 상한을 넘은 것은 버려져 없다 */
  pushes(): { event: string; data: unknown; directory?: string }[]
  /** host.locale.register 로 올려 둔 언어 팩 — 해제하면 빠진다 */
  locales(): { language: string; label: string; messages: Record<string, string>; version?: string }[]
  /** host.grammars.register 로 올려 둔 문법(scope "app" 만 올린다) — 해제하면 빠진다 */
  grammars(): ServiceGrammar[]
  /** host.skills.register · agents.register 로 올려 둔 것 — 해제하면 빠진다 */
  skills(): ({ name: string } & ({ content: string } | { path: string } | { dir: string }))[]
  agents(): ({ name: string } & ({ content: string } | { path: string }))[]
  /** host.lsp.register 로 올려 둔 언어 서버 */
  lspServers(): { languageId: string; extensions: string[]; command: string }[]
  /** 마이크가 열려 있나 */
  microphoneOpen(): boolean
  /** 마이크에 소리 조각이 들어온 것처럼 서비스의 onChunk 를 부른다 — 열려 있지 않으면 던진다 */
  pushMicrophone(samples: Float32Array): void
  /** 앱이 마이크를 닫은 것처럼 onClose 를 부르고 닫는다 — tail 을 안 주면 빈 것. 열려 있지 않으면 던진다. 가짜 host 의 stop() 은 빈 tail 로 'stopped' 를 곧바로 알린다 */
  closeMicrophone(reason: MicrophoneCloseReason, tail?: Float32Array): void
  /** host.process.fork 로 띄운 프로세스 — 띄운 순서대로, 끝난 것도 남는다(running 이 false). 가짜 host 는 스크립트를 실행하지 않고 파일 · 권한 · 바깥 요청 점검도 하지 않는다 */
  processes(): FakeProcess[]
  /** host.composer.register 로 올려 둔 입력창 버튼 — 지금 툴팁 · 아이콘 경로 · 켜짐. 걷거나 서비스를 내리면 빠진다(가짜 host 는 아이콘 파일을 읽지 않는다) */
  composerButtons(): (ServiceComposerButton & { active: boolean; live?: ServiceComposerLive })[]
  /** 사용자가 그 버튼을 누른 것처럼 action 을 부른다 — directory 가 ExposedCall.directory 로 가고, 그 프로젝트에서 켜져 있어야 한다(아니면 던진다). 결과는 JSON 으로 오간 값 */
  pressComposerButton(id: string, call: { directory: string }): Promise<unknown>
  /** 사용자가 패널에서 눌러 보낸 service.call 처럼 부른다 — 그 뒤 30초 동안 sso.reauth 한 번이 not-allowed 없이 calls 로 간다(가면 누름을 지운다). call 은 누르지 않은 호출이다 */
  pressPanel(name: string, params?: unknown, call?: ExposedCall): Promise<unknown>
  /** host.call 로 부른 것의 기록 — 허용 앞문을 지난 것만 */
  calls: { method: string; params: unknown; directory?: string }[]
  /** host.tools.register 로 올려 둔 AI 도구 — AI 에 보이는 이름(`<id>_<이름>`). 해제하거나 서비스를 내리면 빠진다 */
  tools(): { name: string; description: string; inputSchema: Record<string, unknown> }[]
  /** AI 가 그 도구를 부른 것처럼 run 을 부른다 — 그 프로젝트에서 서비스가 켜져 있어야 한다(아니면 던진다) */
  callTool(name: string, args: Record<string, unknown>, call: ServiceToolCall): Promise<string>
  /** host.mcp.register 로 선언해 둔 MCP 서버 — 가짜 host 는 띄우지 않는다 */
  mcpServers(): ServiceMcpServer[]
  /** host.settings 가 돌려주는 값 */
  settings: Record<string, unknown>
  /** 서비스를 내린다 — 해제 함수 · ctx.effect 정리 · 소식 구독 해제 */
  dispose(): Promise<void>
}

/** host.process.fork 로 띄운 것처럼 기록한 프로세스 */
export interface FakeProcess {
  script: string
  args: string[]
  /** 서비스가 post 로 보낸 메시지(구조화 복제한 값) */
  posted: unknown[]
  /** 아직 끝나지 않았나 — kill · exit · 서비스를 내리면 false */
  running: boolean
  /** 프로세스가 메시지를 보낸 것처럼 서비스의 onMessage 를 부른다 — 끝났으면 던진다 */
  send(message: unknown): void
  /** 프로세스가 끝난(죽은) 것처럼 서비스의 onExit 를 부른다 — 이미 끝났으면 아무것도 안 한다 */
  exit(code: number): void
}

export declare function createFakeHost(options?: FakeHostOptions): FakeHost
