// 받아쓰기 스트림(service/speech.mjs) · 워커 수명(workerPool.mjs) · 파일 대조(assets.mjs) — 엔진은 가짜 워커로.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { checkSpeechAssets, runtimePackage } from '../service/assets.mjs'
import { Speech } from '../service/speech.mjs'
import { IDLE_MS, processSpawn } from '../service/workerPool.mjs'
import { fakeWorkers, quiet, voiced, type FakeWorkers } from './fakes'

const ok = async () => ({ ok: true })
const speechWith = (workers: FakeWorkers, check: (root: string) => Promise<unknown> = ok) => new Speech({ spawn: workers.spawn, root: '/plugin', check })
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

/** 시험이 만든 임시 폴더 — 끝나면 지운다 */
const temps: string[] = []
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
})
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})

describe('실시간 받아쓰기 (Speech)', () => {
  it('처음 열 때 엔진을 띄우고, 조각을 흘려 확정 · 임시 글을 받고, 정지하면 받아쓴 글', async () => {
    const workers = fakeWorkers()
    const speech = speechWith(workers)
    const partials: unknown[] = []
    const stream = speech.openStream('ko', (partial: unknown) => partials.push(partial))
    stream.write(voiced())
    stream.write(voiced())
    await vi.waitFor(() => expect(partials.length).toBeGreaterThan(0))
    const result = await stream.stop()
    expect(result.text).toMatch(/^말×\d+$/)
    expect(result.audioSeconds).toBeCloseTo(0.2)
    expect(workers.spawned).toBe(1)
    expect(workers.requests[0]).toEqual({ type: 'stream-start', id: 1, language: 'ko' })
    speech.shutdown()
  })

  it('엔진이 뜨는 동안 · 앞 조각의 답을 기다리는 동안 온 조각은 하나로 합쳐 보낸다', async () => {
    const workers = fakeWorkers()
    const speech = speechWith(workers)
    const stream = speech.openStream('ko', () => {})
    for (let i = 0; i < 5; i++) stream.write(voiced())
    await vi.waitFor(() => expect(workers.requests.some((request) => request.type === 'stream-feed')).toBe(true))
    const feeds = workers.requests.filter((request) => request.type === 'stream-feed')
    expect(feeds).toHaveLength(1)
    expect(feeds[0]!.samples!.length).toBe(5 * 1600)
    await stream.stop()
    speech.shutdown()
  })

  it('열려 있는데 또 열면 busy, 끝난 뒤에는 열린다 — 워커는 다시 띄우지 않는다', async () => {
    const workers = fakeWorkers()
    const speech = speechWith(workers)
    const first = speech.openStream('ko', () => {})
    expect(() => speech.openStream('ko', () => {})).toThrow(expect.objectContaining({ code: 'busy' }))
    await first.stop()
    const second = speech.openStream('ko', () => {})
    await second.stop()
    expect(workers.spawned).toBe(1)
    speech.shutdown()
  })

  it('취소 — done 은 cancelled, 워커에 stream-cancel 을 보내고 살려 둔다', async () => {
    const workers = fakeWorkers()
    const speech = speechWith(workers)
    const stream = speech.openStream('ko', () => {})
    stream.write(voiced())
    await vi.waitFor(() => expect(workers.requests.some((request) => request.type === 'stream-feed')).toBe(true))
    stream.cancel()
    await expect(stream.done).rejects.toMatchObject({ code: 'cancelled' })
    expect(workers.requests.at(-1)).toMatchObject({ type: 'stream-cancel' })
    expect(workers.killed).toBe(0)
    speech.shutdown()
  })

  it('엔진 · 모델 파일이 없으면 unavailable — 그 뒤로는 마이크를 열기 전에 안다', async () => {
    const workers = fakeWorkers()
    const speech = speechWith(workers, async () => ({ ok: false, reason: 'missing', file: 'models/model.int8.onnx' }))
    expect(speech.unavailable).toBe(false) // 대조 전에는 막지 않는다
    const stream = speech.openStream('ko', () => {})
    await expect(stream.done).rejects.toMatchObject({ code: 'unavailable' })
    expect(speech.unavailable).toBe(true)
    expect(workers.spawned).toBe(0)
  })

  it('엔진이 못 뜨면(fatal) failed', async () => {
    const workers = fakeWorkers()
    workers.fatal = 'model load failed'
    const speech = speechWith(workers)
    const stream = speech.openStream('ko', () => {})
    await expect(stream.done).rejects.toMatchObject({ code: 'failed' })
    expect(workers.killed).toBe(1)
  })

  it('정지 뒤 60초에 답이 없으면 timeout — 워커를 죽인다', async () => {
    vi.useFakeTimers()
    const workers = fakeWorkers()
    workers.silent = true
    const speech = speechWith(workers)
    const stream = speech.openStream('ko', () => {})
    await vi.advanceTimersByTimeAsync(1)
    const done = stream.stop()
    done.catch(() => {})
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(done).rejects.toMatchObject({ code: 'timeout' })
    expect(workers.killed).toBe(1)
  })

  it('5분 쉬면 엔진을 내리고, 다음 녹음에 다시 띄운다', async () => {
    vi.useFakeTimers()
    const workers = fakeWorkers()
    const speech = speechWith(workers)
    const first = speech.openStream('ko', () => {})
    await vi.advanceTimersByTimeAsync(1)
    const done = first.stop()
    await vi.advanceTimersByTimeAsync(1)
    await done
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(workers.killed).toBe(1)
    const second = speech.openStream('ko', () => {})
    await vi.advanceTimersByTimeAsync(1)
    expect(workers.spawned).toBe(2)
    second.cancel()
    speech.shutdown()
  })

  it('모양이 틀린 조각은 invalid 로 던지고, 서비스가 내려가면 열린 것은 unavailable', async () => {
    const speech = speechWith(fakeWorkers())
    const stream = speech.openStream('ko', () => {})
    expect(() => stream.write(new Float32Array(0))).toThrow(expect.objectContaining({ code: 'invalid' }))
    expect(() => stream.write(new Int16Array(10))).toThrow(expect.objectContaining({ code: 'invalid' }))
    speech.shutdown()
    await expect(stream.done).rejects.toMatchObject({ code: 'unavailable' })
    expect(() => speech.openStream('ko', () => {})).toThrow(expect.objectContaining({ code: 'unavailable' }))
  })
})

describe('엔진 프로세스 (processSpawn)', () => {
  /** host.process.fork 흉내 — 돌려줄 때를 시험이 정한다 */
  function stubFork() {
    const posted: unknown[] = []
    const handlers: { message?: (m: unknown) => void; exit?: (code: number) => void } = {}
    let killed = 0
    let resolve!: (child: unknown) => void
    let reject!: (error: unknown) => void
    const forked: string[] = []
    const fork = (script: string) => {
      forked.push(script)
      return new Promise((ok, no) => ((resolve = ok), (reject = no)))
    }
    const child = { post: (m: unknown) => void posted.push(m), onMessage: (h: (m: unknown) => void) => void (handlers.message = h), onExit: (h: (code: number) => void) => void (handlers.exit = h), kill: () => void killed++ }
    return { fork, forked, posted, handlers, child, killed: () => killed, resolve: () => resolve(child), reject: (code: string) => reject(Object.assign(new Error(code), { code })) }
  }
  const on = () => {
    const messages: unknown[] = []
    let exited = false
    return { messages, exited: () => exited, events: { message: (m: unknown) => void messages.push(m), exit: () => void (exited = true) } }
  }

  it('worker.mjs 를 띄우고, 뜨기 전 요청은 쥐었다가 보낸다 — 메시지 · 끝남을 넘긴다', async () => {
    const stub = stubFork()
    const seen = on()
    const handle = processSpawn(stub.fork)('/the/plugin', seen.events)
    expect(stub.forked).toEqual(['worker.mjs'])
    handle.post({ type: 'stream-feed', id: 1 })
    stub.resolve()
    await settle()
    expect(stub.posted).toEqual([{ type: 'stream-feed', id: 1 }])
    handle.post({ type: 'stream-feed', id: 2 })
    expect(stub.posted).toHaveLength(2)
    stub.handlers.message!({ type: 'ready' })
    stub.handlers.exit!(1)
    expect(seen.messages).toEqual([{ type: 'ready' }])
    expect(seen.exited()).toBe(true)
  })

  it('뜨기 전에 죽이면 뜨자마자 끈다', async () => {
    const stub = stubFork()
    const handle = processSpawn(stub.fork)('/the/plugin', on().events)
    handle.kill()
    stub.resolve()
    await settle()
    expect(stub.killed()).toBe(1)
    expect(stub.posted).toEqual([])
  })

  it('못 띄우면 fatal 로 알린다', async () => {
    const stub = stubFork()
    const seen = on()
    processSpawn(stub.fork)('/the/plugin', seen.events)
    stub.reject('process-limit')
    await settle()
    expect(seen.messages).toEqual([{ type: 'fatal', message: 'process-limit' }])
  })
})

describe('엔진 · 모델 대조 (checkSpeechAssets)', () => {
  function folder(models: { file: string; body: string }[]) {
    const root = tempDir('voice-input-assets-')
    for (const file of [path.join('node_modules', 'sherpa-onnx-node', 'package.json'), path.join('node_modules', runtimePackage(process.platform, process.arch), 'sherpa-onnx.node')]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), 'x')
    }
    mkdirSync(path.join(root, 'models'))
    for (const model of models) writeFileSync(path.join(root, 'models', model.file), model.body)
    return root
  }
  const spec = (file: string, body: string) => ({ file, size: body.length, sha256: createHash('sha256').update(body).digest('hex') })

  it('다 있고 같으면 ok, 없으면 missing, 크기 · sha256 이 다르면 mismatch', async () => {
    const models = [spec('a.onnx', 'aaa')]
    expect(await checkSpeechAssets(folder([{ file: 'a.onnx', body: 'aaa' }]), { models })).toEqual({ ok: true })
    expect(await checkSpeechAssets(folder([]), { models })).toMatchObject({ ok: false, reason: 'missing' })
    expect(await checkSpeechAssets(folder([{ file: 'a.onnx', body: 'aab' }]), { models })).toMatchObject({ ok: false, reason: 'mismatch' })
    expect(await checkSpeechAssets(folder([{ file: 'a.onnx', body: 'aaaa' }]), { models })).toMatchObject({ ok: false, reason: 'mismatch' })
  })

  it('네이티브 패키지 이름 — win32 는 win', () => {
    expect(runtimePackage('win32', 'x64')).toBe('sherpa-onnx-win-x64')
    expect(runtimePackage('darwin', 'arm64')).toBe('sherpa-onnx-darwin-arm64')
  })
})
