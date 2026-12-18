// 음성 입력 서비스 — 묶은 번들을 SDK 의 가짜 host 에 올려 버튼 → 마이크 → 받아쓰기 → 입력창에 넣기 · 보내기 흐름을 본다. 엔진은 가짜 워커(fakes.ts).
// 앱이 실제로 녹음하고 버튼 · 알림을 그리는 것, 진짜 엔진의 받아쓰기는 여기서 못 본다(README "개발").
import path from 'node:path'
import { build } from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { createFakeHost } from '../../../sdk/litecode-service-testing.mjs'
import { fakeWorkers, quiet, voiced, type FakeWorkers } from './fakes'

const here = path.resolve(import.meta.dirname, '..')
type Factory = (deps?: { spawn?: FakeWorkers['spawn']; check?: () => Promise<unknown> }) => never
let createVoiceService: Factory
let titleOf: (view: Record<string, unknown>) => string
let readSettings: (values: Record<string, unknown>) => { autoSend: boolean; language: string }

beforeAll(async () => {
  // zip 에 들어가는 service.mjs 와 같은 묶음
  const out = await build({ entryPoints: [path.join(here, 'service/index.mjs')], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' })
  const bundle = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString('base64')}`)
  ;({ createVoiceService, titleOf, readSettings } = bundle)
})

const DIR = '/work/a'

function start(options: { settings?: Record<string, unknown>; microphoneError?: 'microphone-denied' | 'permission-missing'; workers?: FakeWorkers | 'process'; check?: () => Promise<unknown>; text?: string; composeError?: string } = {}) {
  const workers = options.workers === 'process' ? undefined : options.workers ?? fakeWorkers(options.text === undefined ? undefined : (samples) => (samples.some((sample) => sample !== 0) ? options.text! : ''))
  const composed: { text: string; send: boolean }[] = []
  /** chat.compose 에 넘긴 값 그대로 */
  const composeParams: unknown[] = []
  const notices: { title: string; level: string }[] = []
  const fake = createFakeHost({
    id: 'voice-input',
    scope: 'app',
    events: ['chat.turnEnded'],
    settings: options.settings ?? {},
    ...(options.microphoneError && { microphoneError: options.microphoneError }),
    calls: {
      'chat.compose': (params) => {
        composeParams.push(params)
        if (options.composeError) throw Object.assign(new Error(options.composeError), { code: options.composeError })
        const { text, send } = params as { text: string; send?: boolean }
        composed.push({ text, send: send === true })
      },
      'chat.current': () => ({ conversationId: 'c1', title: '대화' }),
      'panel.notify': (params) => void notices.push(params as { title: string; level: string }),
    },
  })
  fake.mount(createVoiceService({ ...(workers && { spawn: workers.spawn }), check: options.check ?? (async () => ({ ok: true })) }))
  const button = () => fake.composerButtons()[0]!
  const press = () => fake.pressComposerButton('mic', { directory: DIR })
  /** 누르고 마이크가 열려 듣기 시작할 때까지 */
  const listen = async () => {
    await press()
    await expect.poll(() => button().active && fake.microphoneOpen()).toBe(true)
  }
  return { fake, workers: workers!, composed, composeParams, notices, button, press, listen }
}

/** 0.1초 조각을 n 개 밀어 넣고 엔진이 따라오게 한 틈씩 쉰다 */
async function say(fake: ReturnType<typeof createFakeHost>, chunk: () => Float32Array, count: number) {
  for (let i = 0; i < count; i++) {
    fake.pushMicrophone(chunk())
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

describe('입력창 버튼', () => {
  it('켜면 마이크 버튼을 올린다 — 앱 색으로 칠하는 아이콘, 누르면 toggle', () => {
    const { fake, button } = start()
    expect(button()).toEqual({ id: 'mic', icon: 'icons/mic.svg', title: '음성 대화 — 말을 멈추면 저절로 보냅니다', action: 'toggle', active: false })
    expect(fake.names()).toEqual(['toggle'])
  })

  it('툴팁은 80자 안 — 단계마다', () => {
    for (const phase of ['idle', 'requesting', 'recording', 'transcribing'])
      for (const autoSend of [true, false])
        for (const countdown of [true, false]) for (const sending of [true, false]) expect(titleOf({ phase, autoSend, countdown, sending }).length).toBeLessThanOrEqual(80)
  })

  it('서비스가 내려가면 버튼이 걷히고 마이크가 닫힌다', async () => {
    const { fake, listen } = start()
    await listen()
    await fake.dispose()
    expect(fake.composerButtons()).toEqual([])
    expect(fake.microphoneOpen()).toBe(false)
  })
})

describe('음성 대화 (기본)', () => {
  it('말을 멈추면 받아쓴 글만 보내고 마이크를 연 채 계속 듣는다', async () => {
    const { fake, composed, button, listen } = start()
    await listen()
    expect(button().title).toContain('듣는 중')
    await say(fake, voiced, 5)
    await say(fake, quiet, 10) // VAD 가 꺼지고 무음 1초 — 카운트다운(0.7초)을 넘는다
    await expect.poll(() => composed).toEqual([{ text: expect.stringMatching(/^말×\d+$/), send: true }])
    expect(fake.microphoneOpen()).toBe(true)
    await expect.poll(() => button().title).toContain('듣는 중')
    // 두 번째 말도 보낸다 — 새 스트림
    await say(fake, voiced, 3)
    await say(fake, quiet, 10)
    await expect.poll(() => composed.length).toBe(2)
    expect(fake.calls.filter((call) => call.method === 'chat.compose').every((call) => call.directory === DIR)).toBe(true)
  })

  it('다시 누르면 끈다 — 아직 안 보낸 말은 보내지 않고 입력창에 넣는다', async () => {
    const { fake, composed, button, listen, press } = start()
    await listen()
    await say(fake, voiced, 4)
    await press()
    await expect.poll(() => composed).toEqual([{ text: expect.stringMatching(/^말×\d+$/), send: false }])
    expect(button().active).toBe(false)
    expect(fake.microphoneOpen()).toBe(false)
  })

  it('들은 말이 없으면 끌 때 아무것도 넣지 않는다', async () => {
    const { fake, composed, button, listen, press } = start()
    await listen()
    await say(fake, quiet, 3)
    await press()
    await expect.poll(() => button().active).toBe(false)
    expect(composed).toEqual([])
  })

  it('/ · ! 로 시작하는 말은 보내지 않고 입력창에 넣고 끈다', async () => {
    const { fake, composed, notices, listen } = start({ text: '/clear' })
    await listen()
    await say(fake, voiced, 3)
    await say(fake, quiet, 10)
    await expect.poll(() => composed).toEqual([{ text: '/clear', send: false }])
    expect(notices).toEqual([{ title: expect.stringContaining('/ 나 !'), level: 'error' }])
    expect(fake.microphoneOpen()).toBe(false)
  })

  it('그 대화의 답이 실패하면 멈추고 들은 글은 입력창에 — 다른 대화 · 잘 끝난 턴은 그대로', async () => {
    const { fake, composed, notices, listen } = start()
    await listen()
    await say(fake, voiced, 3)
    await fake.emit('chat.turnEnded', { directory: DIR, conversationId: 'other', outcome: 'failed' })
    await fake.emit('chat.turnEnded', { directory: DIR, conversationId: 'c1', outcome: 'done' })
    expect(fake.microphoneOpen()).toBe(true)
    await fake.emit('chat.turnEnded', { directory: DIR, conversationId: 'c1', outcome: 'failed' })
    await expect.poll(() => composed).toEqual([{ text: expect.stringMatching(/^말×/), send: false }])
    expect(notices).toEqual([{ title: '답이 실패해 음성 대화를 멈췄습니다', level: 'error' }])
    expect(fake.microphoneOpen()).toBe(false)
  })
})

describe('받아쓰기 (음성 대화 끔)', () => {
  it('말을 멈춰도 보내지 않고, 다시 누르면 받아쓴 글을 입력창에 넣는다', async () => {
    const { fake, composed, button, listen, press } = start({ settings: { autoSend: '끄기', language: '영어' } })
    await listen()
    expect(button().title).toContain('누르면 받아쓴 글을 입력창에')
    await say(fake, voiced, 3)
    await say(fake, quiet, 10)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(composed).toEqual([])
    await press()
    await expect.poll(() => composed).toEqual([{ text: expect.stringMatching(/^말×/), send: false }])
    expect(button().title).toBe('말로 입력 — 다시 누르면 받아쓴 글을 입력창에 넣습니다')
  })

  it('설정 — 고른 언어를 엔진에 넘기고, 비어 있으면 한국어 · 음성 대화 켬', async () => {
    expect(readSettings({})).toEqual({ autoSend: true, language: 'ko' })
    expect(readSettings({ language: '일본어', autoSend: '끄기' })).toEqual({ autoSend: false, language: 'ja' })
    expect(readSettings({ language: '자동' }).language).toBe('auto')
    const { workers, listen } = start({ settings: { language: '중국어' } })
    await listen()
    await expect.poll(() => workers.requests[0]).toEqual({ type: 'stream-start', id: 1, language: 'zh' })
  })
})

describe('실패', () => {
  it('마이크를 못 열면 끝낸다 — microphone-* 는 앱이 알리니 알리지 않는다', async () => {
    const { button, press, notices } = start({ microphoneError: 'microphone-denied' })
    await press()
    await expect.poll(() => button().active).toBe(false)
    expect(notices).toEqual([])
  })

  it('마이크 권한이 없으면 알린다', async () => {
    const { button, press, notices } = start({ microphoneError: 'permission-missing' })
    await press()
    await expect.poll(() => notices).toEqual([{ title: expect.stringContaining('마이크 권한이 없습니다'), level: 'error' }])
    expect(button().active).toBe(false)
  })

  it('엔진 · 모델 파일이 없으면 알리고, 다음에는 마이크를 열지 않는다', async () => {
    const { fake, button, press, notices } = start({ check: async () => ({ ok: false, reason: 'mismatch', file: 'models/model.int8.onnx' }) })
    await press()
    await expect.poll(() => notices.length).toBe(1)
    expect(notices[0]!.title).toContain('음성 입력을 쓸 수 없습니다')
    expect(button().active).toBe(false)
    expect(fake.microphoneOpen()).toBe(false)
    const asked = fake.calls.length
    await press()
    await expect.poll(() => notices.length).toBe(2)
    expect(button().active).toBe(false)
    expect(fake.calls.slice(asked).map((call) => call.method)).toEqual(['panel.notify']) // 설정 · 대화를 묻지도 않는다
  })

  it('엔진이 죽으면 녹음을 멈추고 알린다', async () => {
    const workers = fakeWorkers()
    workers.fatal = 'engine crashed'
    const { fake, button, press, notices } = start({ workers })
    await press()
    await expect.poll(() => notices).toEqual([{ title: expect.stringContaining('받아쓰지 못했습니다'), level: 'error' }])
    expect(button().active).toBe(false)
    expect(fake.microphoneOpen()).toBe(false)
  })

  it('글은 지금 보는 대화에 — 보내기는 send, 넣기는 커서 자리 (chat.compose target current)', async () => {
    const { fake, composeParams, listen, press } = start()
    await listen()
    await say(fake, voiced, 5)
    await say(fake, quiet, 15)
    await expect.poll(() => composeParams.length).toBe(1)
    await say(fake, voiced, 5)
    await press()
    await expect.poll(() => composeParams.length).toBe(2)
    expect(composeParams).toEqual([
      { text: expect.any(String), target: 'current', send: true },
      { text: expect.any(String), target: 'current', insert: 'cursor' },
    ])
  })

  it('보는 대화가 없어 못 넣으면 그 까닭을 알린다', async () => {
    const { fake, notices, listen, press } = start({ composeError: 'no-conversation', settings: { autoSend: '끄기' } })
    await listen()
    await say(fake, voiced, 5)
    await press()
    await expect.poll(() => notices).toEqual([{ title: expect.stringContaining('넣을 대화가 없습니다'), level: 'error' }])
  })

  it('엔진은 host.process.fork 로 worker.mjs 를 띄운다 — 뜨기 전 요청은 쥐었다 보내고, 죽으면 멈추고 알린다', async () => {
    const { fake, notices, button, press } = start({ workers: 'process' })
    await press()
    await expect.poll(() => fake.processes().length).toBe(1)
    const engine = fake.processes()[0]!
    expect(engine.script).toBe('worker.mjs')
    engine.send({ type: 'ready', loadMs: 1 })
    await expect.poll(() => button().active && fake.microphoneOpen()).toBe(true)
    await expect.poll(() => engine.posted.length).toBeGreaterThan(0)
    engine.exit(1)
    await expect.poll(() => notices).toEqual([{ title: expect.stringContaining('받아쓰지 못했습니다'), level: 'error' }])
    expect(fake.microphoneOpen()).toBe(false)
  })
})

describe('말하는 동안의 글 (입력창 위)', () => {
  it('말하는 동안 누른 프로젝트에 보이고, 보내면 지우고, 다음 말은 새로 보인다 — 입력창에는 넣지 않는다', async () => {
    const { fake, composed, button, listen } = start({ text: '안녕' })
    await listen()
    expect(button().live).toBeUndefined()
    await say(fake, voiced, 8)
    await expect.poll(() => button().live).toEqual({ text: '', tentative: '안녕', directory: DIR })
    expect(composed).toEqual([])
    await say(fake, quiet, 2)
    await expect.poll(() => button().live).toEqual({ text: '안녕', directory: DIR })
    await say(fake, quiet, 10)
    await expect.poll(() => composed).toEqual([{ text: '안녕', send: true }])
    await expect.poll(() => button().live).toBeUndefined()
    expect(button().active).toBe(true)
    await say(fake, voiced, 8)
    await expect.poll(() => button().live?.tentative).toBe('안녕')
  })

  it('같은 글이면 버튼을 다시 바꾸지 않는다', async () => {
    const { fake, button, listen } = start({ text: '안녕', settings: { autoSend: '끄기' } })
    let updates = 0
    const update = fake.host.composer.update
    fake.host.composer.update = (id, change) => void (updates++, update(id, change))
    await listen()
    await say(fake, voiced, 8)
    await expect.poll(() => button().live?.tentative).toBe('안녕')
    const shown = updates
    await say(fake, voiced, 10)
    expect(updates).toBe(shown)
  })

  it('받아쓰기를 끝내 입력창에 넣으면 지운다', async () => {
    const { fake, composed, button, listen, press } = start({ text: '안녕', settings: { autoSend: '끄기' } })
    await listen()
    await say(fake, voiced, 8)
    await expect.poll(() => button().live).toBeDefined()
    await press()
    await expect.poll(() => composed).toEqual([{ text: '안녕', send: false }])
    expect(button().live).toBeUndefined()
  })

  it('엔진이 죽어도 지운다', async () => {
    const { fake, notices, button, press } = start({ workers: 'process' })
    await press()
    await expect.poll(() => fake.processes().length).toBe(1)
    const engine = fake.processes()[0]!
    engine.send({ type: 'ready', loadMs: 1 })
    await expect.poll(() => button().active && fake.microphoneOpen()).toBe(true)
    fake.pushMicrophone(voiced())
    await expect.poll(() => engine.posted.some((sent) => (sent as { type: string }).type === 'stream-feed')).toBe(true)
    engine.send({ type: 'partial', id: 1, final: '들은 글', tentative: '', speaking: true, silentMs: 0, inferMs: 1 })
    await expect.poll(() => button().live?.text).toBe('들은 글')
    engine.exit(1)
    await expect.poll(() => notices.length).toBe(1)
    expect(button().live).toBeUndefined()
  })
})
