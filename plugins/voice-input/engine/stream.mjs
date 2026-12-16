import { joinPieces, leadSilence, SAMPLE_RATE, SEGMENT_LEAD, VAD_WINDOW } from './audio.mjs'

// 실시간 받아쓰기의 워커 쪽 순수한 부분 — sherpa 를 모른다(시험이 닿는 자리). desktop 의 src/services/speech/stream.ts 를 옮겼다(조각만 float).
// SenseVoice 는 스트리밍 모델이 아니라 **말소리 구간 단위로 흉내 낸다**: 조각을 받는 대로 VAD 에 넣고
// - 끝난 구간은 한 번 인식해 **확정**한다(앞 무음 300ms · 512 창 · 구간마다 인식 · 잇기)
// - 말하고 있는 구간은 처음부터 다시 인식해 **임시** 글로 낸다. 주기는 "직전 임시 인식에 걸린 시간의 4배 이상, 최소 0.6초" 로 스스로 늦춘다
//   (느린 PC 에서도 인식이 CPU 의 1/4 을 넘지 않게). 구간은 VAD 가 30초에서 끊는다(워커의 maxSpeechDuration)
// 임시 인식에 넣는 소리는 "마지막 확정 구간 뒤 ~ 지금" 이고, 말이 없는 동안엔 마지막 1초만 남긴다(첫 음절이 안 잘리게).

/** 임시 인식 사이의 최소 간격 */
export const TENTATIVE_MIN_MS = 600
/** 임시 인식 간격 ≥ 직전 임시 인식에 걸린 시간 × 이 값 */
export const TENTATIVE_COST_FACTOR = 4
/** 이보다 짧은 소리는 임시로 인식하지 않는다(한두 음절뿐이라 글이 흔들린다) */
const TENTATIVE_MIN_SAMPLES = SAMPLE_RATE / 2
/** 말이 없는 동안 쥐고 있는 소리 */
const KEEP_SILENT_SAMPLES = SAMPLE_RATE

/** 실시간 받아쓰기 한 번 — 조각(float)을 feed 로 넣고 stop 으로 끝낸다.
 *  vad 는 sherpa Vad 에서 쓰는 만큼(reset · acceptWaveform · isEmpty · isDetected · front(false) · pop · flush), decode 는 소리 → 글 */
export class StreamDecoder {
  window = new Float32Array(VAD_WINDOW)
  filled = 0
  /** 마지막 확정 구간 뒤의 소리(말이 없으면 마지막 1초) */
  tail = new Float32Array(SAMPLE_RATE * 8)
  tailLength = 0
  /** VAD 에 넣은 표본 수 — 구간의 start 와 같은 기준 */
  fed = 0
  texts = []
  tentative = ''
  tentativeAt = -Infinity
  tentativeCost = 0
  /** 확정 인식이 이미 본 소리의 끝(fed) — 구간 앞 진본이 앞 구간 소리를 다시 넣지 않게 */
  solidUntil = 0

  constructor(vad, decode, now = () => performance.now()) {
    this.vad = vad
    this.decode = decode
    this.now = now
    vad.reset()
    this.push(leadSilence())
    /** VAD 가 마지막으로 말소리로 본 때의 fed — 앞에 넣은 무음은 세지 않는다 */
    this.voicedAt = this.fed
  }

  /** 조각 하나 — 확정 글 전부 · 임시 글 · 말소리인지 · VAD 가 꺼진 뒤 지난 소리(ms, 실제 무음은 이 값 + 약 0.5초 — 음성 대화의 말 끝 판정) */
  feed(samples) {
    this.push(samples)
    const at = this.now()
    if (this.vad.isDetected() && this.tailLength >= TENTATIVE_MIN_SAMPLES && at - this.tentativeAt >= Math.max(TENTATIVE_MIN_MS, TENTATIVE_COST_FACTOR * this.tentativeCost)) {
      this.tentative = this.decode(this.tail.slice(0, this.tailLength)).trim()
      this.tentativeAt = this.now()
      this.tentativeCost = this.tentativeAt - at
    }
    const speaking = this.vad.isDetected()
    return { final: joinPieces(this.texts), tentative: this.tentative, speaking, silentMs: speaking ? 0 : Math.round(((this.fed - this.voicedAt) * 1000) / SAMPLE_RATE) }
  }

  /** (마지막 조각과) 남은 소리까지 넣고 열린 구간을 닫아 확정한다 — 받아쓴 글 전부 */
  stop(samples) {
    if (samples) this.push(samples)
    if (this.filled) this.accept(this.window.slice(0, this.filled))
    this.filled = 0
    this.vad.flush()
    this.drain()
    return joinPieces(this.texts)
  }

  /** 512 표본 창으로 잘라 VAD 에 넣는다 — 창에 못 미친 끝은 다음 조각과 잇는다 */
  push(samples) {
    let at = 0
    while (at < samples.length) {
      const take = Math.min(VAD_WINDOW - this.filled, samples.length - at)
      this.window.set(samples.subarray(at, at + take), this.filled)
      this.filled += take
      at += take
      if (this.filled === VAD_WINDOW) {
        this.accept(this.window.slice())
        this.filled = 0
      }
    }
  }

  accept(window) {
    if (this.tailLength + window.length > this.tail.length) {
      const grown = new Float32Array(this.tail.length * 2)
      grown.set(this.tail.subarray(0, this.tailLength))
      this.tail = grown
    }
    this.tail.set(window, this.tailLength)
    this.tailLength += window.length
    this.fed += window.length
    this.vad.acceptWaveform(window)
    this.drain()
    if (this.vad.isDetected()) this.voicedAt = this.fed
    else {
      this.tentative = ''
      this.keep(KEEP_SILENT_SAMPLES)
    }
  }

  /** 끝난 구간을 확정한다 */
  drain() {
    while (!this.vad.isEmpty()) {
      const segment = this.vad.front(false)
      this.texts.push(this.decode(this.segmentAudio(segment)))
      this.vad.pop()
      this.tentative = ''
      this.keep(segment.start === undefined ? 0 : this.fed - (segment.start + segment.samples.length))
    }
  }

  /** 확정 인식에 넣는 소리 — 구간 + 구간 앞의 SEGMENT_LEAD 만큼, tail 로 쥐고 있는 범위 안에서 */
  segmentAudio(segment) {
    const start = segment.start ?? this.fed - segment.samples.length
    const end = start + segment.samples.length
    const from = Math.max(start - SEGMENT_LEAD, this.solidUntil, this.fed - this.tailLength)
    this.solidUntil = Math.max(this.solidUntil, end)
    return this.tail.slice(this.tailLength - (this.fed - from), this.tailLength - (this.fed - end))
  }

  /** tail 의 끝 count 표본만 남긴다 */
  keep(count) {
    const kept = Math.max(0, Math.min(this.tailLength, count))
    this.tail.copyWithin(0, this.tailLength - kept, this.tailLength)
    this.tailLength = kept
  }
}

/** 워커가 메시지 하나에 하는 일 — 답이 없으면(stream-start · stream-cancel · 끝난 스트림의 조각) undefined. VAD 가 하나라 한 번에 하나만 돈다.
 *  parts: { vad, recognize(language, samples) → 글, prepare?(language) — 스트림을 열 때 인식기를 미리 만든다, now? } */
export function speechEngine({ vad, recognize, prepare, now = () => performance.now() }) {
  let stream
  return (request) => {
    const at = now()
    const took = () => Math.round(now() - at)
    try {
      if (request.type === 'stream-start') {
        prepare?.(request.language)
        stream = { id: request.id, decoder: new StreamDecoder(vad, (samples) => recognize(request.language, samples), now) }
        return undefined
      }
      if (stream?.id !== request.id) return undefined
      const { decoder } = stream
      if (request.type === 'stream-feed') return { type: 'partial', id: request.id, ...decoder.feed(request.samples), inferMs: took() }
      stream = undefined
      if (request.type === 'stream-cancel') return undefined
      return { type: 'result', id: request.id, text: decoder.stop(request.samples), inferMs: took() }
    } catch (error) {
      stream = undefined
      return { type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) }
    }
  }
}
