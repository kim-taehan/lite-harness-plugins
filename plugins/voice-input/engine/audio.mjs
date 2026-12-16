// 받아쓰기 엔진의 순수한 부분 — sherpa 를 모른다(워커 · 시험이 같이 쓴다).
// desktop 의 src/services/speech/audio.ts 를 옮겼다. 다른 점: 앱 녹음은 PCM16 으로 왔지만 host.microphone 은 이미 float(pcm ÷ 32768)로 주므로
// 조각을 float 그대로 받는다(앱 워커가 엔진에 넣던 값과 같다). 한 번에 받아쓰기(transcribe)는 앱 화면도 쓰지 않아 옮기지 않았다.

export const SAMPLE_RATE = 16_000
/** 한 번 받아쓰는 녹음의 상한(초) — 앱과 같다 */
export const MAX_SECONDS = 120
export const MAX_SAMPLES = SAMPLE_RATE * MAX_SECONDS
/** 조각 하나의 상한(1초) — host.microphone 은 보통 0.1초씩 준다 */
export const CHUNK_MAX_SAMPLES = SAMPLE_RATE

/** 앞에 붙이는 무음 — 녹음이 0초부터 말로 시작하면 VAD 가 첫 음절을 자른다 ("데이터베이스" → "터베스", 앱 실측) */
export const LEAD_SILENCE_MS = 300

/** 확정 인식이 구간 앞 소리를 함께 보는 폭(0.5초) — VAD 는 말 시작 0.25~0.3초 뒤에야 구간을 열고, SenseVoice 는 말 앞 소리가 없으면
 *  첫 음절을 못 쓴다(앱 실측 2026-10-08). 같은 길이여도 진본(마이크 무음)이 0 보다 낫다 */
export const SEGMENT_LEAD = SAMPLE_RATE / 2
/** Silero VAD 가 한 번에 받는 창(표본 수) */
export const VAD_WINDOW = 512

/** 앞 무음(ms) 만큼의 0 */
export function leadSilence(ms = LEAD_SILENCE_MS) {
  return new Float32Array(Math.round((ms * SAMPLE_RATE) / 1000))
}

/** 구간마다 인식한 글을 한 줄로 — 빈 구간(숨소리 · 잡음)은 버리고 공백으로 잇는다 */
export function joinPieces(texts) {
  return texts
    .map((text) => text.trim())
    .filter(Boolean)
    .join(' ')
}

/** 받은 조각이 엔진에 넣을 만한가 — float, 비어 있지 않고 1초 이하 */
export function isChunk(samples) {
  return samples instanceof Float32Array && samples.length > 0 && samples.length <= CHUNK_MAX_SAMPLES
}

/** 시간 영역 표본의 RMS — 지금 음량 */
export function rms(samples) {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/** 쥐고 있는 조각들을 하나로 — 없으면 undefined */
export function mergeChunks(chunks) {
  if (chunks.length <= 1) return chunks[0]
  const merged = new Float32Array(chunks.reduce((length, chunk) => length + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) {
    merged.set(chunk, at)
    at += chunk.length
  }
  return merged
}

// 서비스 ↔ 워커 메시지 (앱과 같다 — 조각만 float)
// 서비스 → 워커: { type: 'stream-start', id, language } · { type: 'stream-feed', id, samples } · { type: 'stream-stop', id, samples? } · { type: 'stream-cancel', id }
//   feed 는 앞 feed 의 답(partial)을 받은 다음에만 보낸다(밀린 조각은 서비스가 합친다). cancel 은 답이 없다
// 워커 → 서비스: { type: 'ready', loadMs } · { type: 'fatal', message } · { type: 'partial', id, final, tentative, speaking, silentMs, inferMs } ·
//   { type: 'result', id, text, inferMs } · { type: 'error', id, message }
