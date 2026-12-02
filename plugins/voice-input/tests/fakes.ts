// 시험용 가짜 — 엔진(sherpa) 대신 VAD · 인식기 · 워커를 흉내 낸다. 진짜 엔진으로 글이 나오는지는 README "개발" 의 수동 확인.
import { speechEngine } from '../engine/stream.mjs'

/** 소리가 있는 창(0 이 아닌 표본이 하나라도)이 오면 말소리 구간을 열고, 조용한 창이 오면 닫아 내놓는 VAD (desktop 시험과 같다) */
export class FakeVad {
  windows: number[] = []
  private fed = 0
  private open: { start: number; parts: Float32Array[] } | undefined
  private queue: { samples: Float32Array; start: number }[] = []
  reset(): void {
    this.fed = 0
    this.open = undefined
    this.queue = []
  }
  acceptWaveform(samples: Float32Array): void {
    this.windows.push(samples.length)
    if (samples.some((sample) => sample !== 0)) (this.open ??= { start: this.fed, parts: [] }).parts.push(samples)
    else this.close()
    this.fed += samples.length
  }
  isEmpty(): boolean {
    return this.queue.length === 0
  }
  isDetected(): boolean {
    return this.open !== undefined
  }
  front(): { samples: Float32Array; start: number } {
    return this.queue[0]!
  }
  pop(): void {
    this.queue.shift()
  }
  flush(): void {
    this.close()
  }
  private close(): void {
    if (!this.open) return
    const samples = new Float32Array(this.open.parts.reduce((length, part) => length + part.length, 0))
    let at = 0
    for (const part of this.open.parts) {
      samples.set(part, at)
      at += part.length
    }
    this.queue.push({ samples, start: this.open.start })
    this.open = undefined
  }
}

/** 소리가 있는 표본 수만큼 말한 것으로 — "말×<표본 수>" */
export const countLoud = (samples: Float32Array): string => {
  const loud = samples.filter((sample) => sample !== 0).length
  return loud ? `말×${loud}` : ''
}

export interface FakeWorkers {
  spawn: (root: string, on: { message(reply: unknown): void; exit(): void }) => { post(request: unknown): void; kill(): void }
  /** 띄운 횟수 · 죽인 횟수 · 받은 요청 */
  spawned: number
  killed: number
  requests: { type: string; id?: number; samples?: Float32Array }[]
  /** ready 대신 fatal 로 답하게 */
  fatal?: string
  /** 요청에 답하지 않게(기한 시험) */
  silent?: boolean
}

/** 엔진 워커 흉내 — 진짜 워커처럼 비동기로 답하고, 메시지마다 하는 일은 진짜 speechEngine(가짜 VAD · 인식기)이 한다 */
export function fakeWorkers(recognize: (samples: Float32Array) => string = countLoud): FakeWorkers {
  const workers: FakeWorkers = {
    spawned: 0,
    killed: 0,
    requests: [],
    spawn(_root, on) {
      workers.spawned++
      let alive = true
      const engine = speechEngine({ vad: new FakeVad(), recognize: (_language: string, samples: Float32Array) => recognize(samples) })
      setTimeout(() => alive && on.message(workers.fatal ? { type: 'fatal', message: workers.fatal } : { type: 'ready', loadMs: 1 }), 0)
      return {
        post(request) {
          workers.requests.push(request as FakeWorkers['requests'][number])
          if (workers.silent) return
          setTimeout(() => {
            if (!alive) return
            const reply = engine(request)
            if (reply) on.message(reply)
          }, 0)
        },
        kill() {
          workers.killed++
          alive = false
        },
      }
    },
  }
  return workers
}

/** 0.1초 조각 — 말(0 이 아닌 값) 또는 무음 */
export const voiced = (value = 0.25): Float32Array => new Float32Array(1600).fill(value)
export const quiet = (): Float32Array => new Float32Array(1600)
