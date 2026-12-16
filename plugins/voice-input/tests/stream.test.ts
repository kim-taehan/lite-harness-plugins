// 실시간 받아쓰기의 워커 쪽 순수한 부분(engine/stream.mjs) — 가짜 VAD · 가짜 인식기 · 가짜 시계로. desktop 의 speech.stream 시험에서 옮겼다.
import { describe, expect, it } from 'vitest'
import { leadSilence, mergeChunks, rms, VAD_WINDOW } from '../engine/audio.mjs'
import { speechEngine, StreamDecoder, TENTATIVE_MIN_MS } from '../engine/stream.mjs'
import { countLoud, FakeVad } from './fakes'

const speech = (windows: number, value = 0.25): Float32Array => new Float32Array(windows * VAD_WINDOW).fill(value)
const silence = (windows: number): Float32Array => new Float32Array(windows * VAD_WINDOW)
/** 앞 무음(4800표본)이 창 경계에 맞게 무음을 조금 더 넣은 디코더 — 이 뒤의 조각은 창과 줄이 맞는다 */
function aligned(decode = countLoud, now = clock().now): StreamDecoder {
  const decoder = new StreamDecoder(new FakeVad(), decode, now)
  decoder.feed(new Float32Array(VAD_WINDOW - (leadSilence().length % VAD_WINDOW)))
  return decoder
}
function clock() {
  const state = { at: 0, now: () => state.at }
  return state
}

describe('조각을 받아 확정 · 임시 글로 (StreamDecoder)', () => {
  it('앞에 무음 300ms 를 넣고, 조각이 어떻게 잘려 오든 512 표본 창으로 VAD 에 넣는다', () => {
    const vad = new FakeVad()
    const decoder = new StreamDecoder(vad, countLoud, clock().now)
    decoder.feed(new Float32Array(1600))
    decoder.feed(new Float32Array(1600))
    expect(leadSilence().length).toBe(4800)
    expect(vad.windows.every((length) => length === VAD_WINDOW)).toBe(true)
    expect(vad.windows.length).toBe(Math.floor((4800 + 3200) / VAD_WINDOW))
  })

  it('말하는 동안엔 그 구간을 처음부터 다시 인식해 임시 글로, 구간이 끝나면 한 번 인식해 확정한다', () => {
    const decoder = aligned()
    const speaking = decoder.feed(speech(20))
    expect(speaking).toMatchObject({ final: '', speaking: true, silentMs: 0 })
    expect(speaking.tentative).toBe(`말×${20 * VAD_WINDOW}`)
    const ended = decoder.feed(silence(2))
    expect(ended).toMatchObject({ final: `말×${20 * VAD_WINDOW}`, tentative: '', speaking: false })
  })

  it('말 끝 신호 — 꺼지면 마지막으로 켜졌던 창 뒤에 넣은 소리만큼 silentMs 가 는다', () => {
    const decoder = aligned()
    decoder.feed(speech(4))
    expect(decoder.feed(silence(1)).silentMs).toBe(32)
    expect(decoder.feed(silence(25)).silentMs).toBe(Math.round((26 * VAD_WINDOW * 1000) / 16000))
  })

  it('임시 인식은 0.6초에 한 번까지 — 그사이 조각은 VAD 에만 넣고 앞의 임시 글을 그대로 돌려준다', () => {
    const time = clock()
    let decodes = 0
    const decoder = aligned((samples) => (decodes++, countLoud(samples)), time.now)
    const first = decoder.feed(speech(20)).tentative
    time.at += TENTATIVE_MIN_MS - 1
    expect(decoder.feed(speech(1)).tentative).toBe(first)
    expect(decodes).toBe(1)
    time.at += 1
    expect(decoder.feed(speech(1)).tentative).toBe(`말×${22 * VAD_WINDOW}`)
  })

  it('정지 — 남은 소리를 넣고 열려 있던 구간을 닫아 확정한다. 마지막 조각을 실어도 된다', () => {
    const decoder = aligned()
    decoder.feed(speech(3))
    expect(decoder.stop(new Float32Array(100).fill(0.5))).toBe(`말×${3 * VAD_WINDOW + 100}`)
  })

  it('끝난 구간마다 확정해 공백으로 잇는다', () => {
    const decoder = aligned()
    decoder.feed(speech(2))
    decoder.feed(silence(2))
    decoder.feed(speech(3))
    expect(decoder.stop()).toBe(`말×${2 * VAD_WINDOW} 말×${3 * VAD_WINDOW}`)
  })
})

describe('워커가 메시지 하나에 하는 일 (speechEngine)', () => {
  const engine = (recognize = countLoud) => speechEngine({ vad: new FakeVad(), recognize: (_language: string, samples: Float32Array) => recognize(samples), now: () => 0 })

  it('start 는 답이 없고, feed 마다 partial, stop 은 result', () => {
    const run = engine()
    expect(run({ type: 'stream-start', id: 1, language: 'ko' })).toBeUndefined()
    expect(run({ type: 'stream-feed', id: 1, samples: speech(2) })).toMatchObject({ type: 'partial', id: 1, speaking: true })
    expect(run({ type: 'stream-stop', id: 1 })).toEqual({ type: 'result', id: 1, text: `말×${2 * VAD_WINDOW}`, inferMs: 0 })
  })

  it('취소한 스트림 · 모르는 번호의 조각과 정지는 답이 없다', () => {
    const run = engine()
    run({ type: 'stream-start', id: 1, language: 'ko' })
    expect(run({ type: 'stream-cancel', id: 1 })).toBeUndefined()
    expect(run({ type: 'stream-feed', id: 1, samples: speech(1) })).toBeUndefined()
    expect(run({ type: 'stream-stop', id: 2 })).toBeUndefined()
  })

  it('인식이 던지면 그 번호의 error — 스트림은 끝난다', () => {
    const run = engine(() => {
      throw new Error('boom')
    })
    run({ type: 'stream-start', id: 3, language: 'ko' })
    expect(run({ type: 'stream-feed', id: 3, samples: speech(20) })).toEqual({ type: 'error', id: 3, message: 'boom' })
    expect(run({ type: 'stream-stop', id: 3 })).toBeUndefined()
  })
})

describe('도우미', () => {
  it('조각 합치기 · 음량', () => {
    expect(mergeChunks([])).toBeUndefined()
    expect(Array.from(mergeChunks([new Float32Array([1]), new Float32Array([2, 3])])!)).toEqual([1, 2, 3])
    expect(rms(new Float32Array([0.5, -0.5]))).toBeCloseTo(0.5)
  })
})
