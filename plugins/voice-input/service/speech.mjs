import { CHUNK_MAX_SAMPLES, MAX_SAMPLES, MAX_SECONDS, mergeChunks, SAMPLE_RATE } from '../engine/audio.mjs'
import { SpeechWorkerPool } from './workerPool.mjs'

// 받아쓰기 — 실시간 스트림 하나씩. desktop 의 src/services/speech/speech.ts 를 옮겼다(앱 화면이 쓰는 실시간 길만 — 한 번에 받아쓰기와 그 대기 줄은 앱도 쓰지 않아 뺐다).
// - 엔진은 워커 스레드에 있고(workerPool.mjs) **처음 쓸 때 띄우고 5분 쉬면 내린다**. 기한 초과는 워커를 죽이고 다음 요청 때 다시 띄운다
// - 한 번에 하나 — 열려 있는데 또 열면 busy. 워커에는 **앞 조각의 답을 받은 뒤에만** 다음을 보내고 그사이 온 조각은 하나로 합친다
//   (인식이 밀려도 조각이 쌓이지 않고, 임시 글은 늘 가장 최근 소리까지 본다). 녹음 상한 120초를 넘는 조각은 버린다
// - 기한: 연 때부터 상한 + 60초, 정지 뒤 60초. 취소는 워커를 죽이지 않는다(조각 하나의 인식은 짧다)
// - 엔진 · 모델 대조(239MB 를 읽는다)는 처음 열 때 한 번 뒤에서 돌고, 그동안 온 스트림은 대조를 기다린다(앱은 앱이 뜰 때 했다)

const DEADLINE_MS = 60_000
/** 연 때부터의 기한 — 녹음 상한 + 마지막 인식 */
const STREAM_DEADLINE_MS = MAX_SECONDS * 1000 + DEADLINE_MS

/** 받아쓰기 실패 — code: invalid(조각 모양이 틀림) · unavailable(엔진 · 모델 파일이 없거나 손상, 또는 내려감) · busy(다른 스트림이 열림) ·
 *  timeout(기한 초과) · cancelled(취소) · failed(엔진이 못 떴거나 인식 중 죽음) */
export class SpeechError extends Error {
  constructor(code, detail) {
    super(detail ? `${code} (${detail})` : code)
    this.name = 'SpeechError'
    this.code = code
  }
}

export class Speech {
  /** @param options.spawn 워커 띄우기(workerPool threadSpawn 모양) · root 엔진 · 모델 폴더 · check(root) 파일 대조 */
  constructor({ spawn, root, check }) {
    this.root = root
    this.check = check
    this.assets = undefined
    this.checked = undefined
    this.running = undefined
    this.seq = 0
    this.disposed = false
    this.pool = new SpeechWorkerPool(spawn, root, {
      reply: (reply) => this.onReply(reply),
      dropped: (why) => this.onDropped(why),
      changed: () => {},
    })
  }

  /** 마이크를 열기 전에 아는 "못 쓴다" — 대조가 끝나 파일이 없거나 손상됐다. 대조 전 · 중은 막지 않는다 */
  get unavailable() {
    return this.assets !== undefined && !this.assets.ok
  }

  /** 대조를 (한 번) 시작한다 */
  verify() {
    this.checked ??= Promise.resolve()
      .then(() => this.check(this.root))
      .catch(() => ({ ok: false, reason: 'missing', file: '' }))
      .then((assets) => {
        this.assets = assets
        return assets
      })
    return this.checked
  }

  /** 실시간 받아쓰기를 연다 — 조각은 write(float), 확정 · 임시 글은 onPartial({ final, tentative, speaking, silentMs }), 끝은 stop().
   *  done 은 어느 길로든 끝나면 { text, audioSeconds, inferSeconds } 또는 SpeechError. 엔진이 뜨는 동안 온 조각은 쥐었다가 뜬 뒤에 보낸다 */
  openStream(language, onPartial) {
    if (this.disposed) throw new SpeechError('unavailable')
    if (this.running) throw new SpeechError('busy')
    let job
    const done = new Promise((resolve, reject) => {
      job = { language, resolve, reject, pending: [], total: 0, open: false, awaiting: false, stopping: false, inferMs: 0, partial: onPartial }
    })
    done.catch(() => {}) // 끝을 안 듣는 쪽(취소만 하는 쪽)이 있어도 처리 안 된 거절이 되지 않게
    this.running = job
    this.pool.busy()
    job.deadline = setTimeout(() => this.finish(job, new SpeechError('timeout'), true), STREAM_DEADLINE_MS)
    void this.work(job)
    return {
      done,
      write: (samples) => this.write(job, samples),
      stop: () => {
        this.stopStream(job)
        return done
      },
      cancel: () => this.cancel(job),
    }
  }

  write(job, samples) {
    if (!(samples instanceof Float32Array) || samples.length === 0 || samples.length > CHUNK_MAX_SAMPLES) throw new SpeechError('invalid')
    const room = MAX_SAMPLES - job.total
    if (this.running !== job || job.stopping || room <= 0) return
    const chunk = samples.length > room ? samples.slice(0, room) : samples
    job.pending.push(chunk)
    job.total += chunk.length
    this.flush(job)
  }

  stopStream(job) {
    if (this.running !== job || job.stopping) return
    job.stopping = true
    clearTimeout(job.deadline)
    job.deadline = setTimeout(() => this.finish(job, new SpeechError('timeout'), true), DEADLINE_MS)
    this.flush(job)
  }

  /** 쥐고 있는 조각을 워커에 보낸다 — 앞 조각의 답을 기다리는 중이면 두고(답이 오면 다시 불린다), 여럿이면 합친다. 정지면 남은 것과 함께 stop */
  flush(job) {
    const id = job.id // 워커에 stream-start 를 보낸 뒤(open)에만 있다
    if (!job.open || id === undefined || job.awaiting || !this.pool.alive) return
    if (!job.stopping && !job.pending.length) return
    const samples = mergeChunks(job.pending.splice(0))
    job.awaiting = true
    if (job.stopping) this.pool.post({ type: 'stream-stop', id, ...(samples && { samples }) })
    else if (samples) this.pool.post({ type: 'stream-feed', id, samples })
  }

  async work(job) {
    const assets = await this.verify()
    if (this.running !== job) return // 기다리는 사이 취소 · 기한
    if (!assets.ok) return this.finish(job, new SpeechError('unavailable', `${assets.reason} ${assets.file}`))
    const failure = await this.pool.ensure()
    if (this.running !== job) return
    if (failure !== undefined || !this.pool.alive) return this.finish(job, new SpeechError('failed', failure))
    job.id = ++this.seq
    this.pool.post({ type: 'stream-start', id: job.id, language: job.language })
    job.open = true
    this.flush(job)
  }

  onReply(reply) {
    const job = this.running
    if (!job || job.id !== reply.id) return
    if (reply.type === 'error') return this.finish(job, new SpeechError('failed', reply.message))
    if (reply.type === 'partial') {
      job.awaiting = false
      job.inferMs += reply.inferMs
      job.partial({ final: reply.final, tentative: reply.tentative, speaking: reply.speaking, silentMs: reply.silentMs })
      return this.flush(job)
    }
    job.resolve({ text: reply.text, audioSeconds: job.total / SAMPLE_RATE, inferSeconds: (job.inferMs + reply.inferMs) / 1000 })
    this.finish(job)
  }

  /** 워커가 내려갔다 — 답을 기다리던 스트림(보낸 뒤 워커가 죽었다)은 실패한다. 뜨기를 기다리던 것은 work() 가 끝낸다 */
  onDropped(why) {
    if (this.running?.id !== undefined) this.finish(this.running, new SpeechError('failed', why))
  }

  /** 도는 스트림을 끝낸다 — error 가 없으면 이미 resolve 했다. kill 이면 워커도 죽인다(추론은 중간에 못 멈춘다) */
  finish(job, error, kill = false) {
    if (this.running !== job) return
    this.running = undefined
    clearTimeout(job.deadline)
    if (error) job.reject(error)
    if (kill) this.pool.drop()
    if (!this.disposed && this.pool.alive) this.pool.idleSoon()
  }

  /** 버린다 — done 은 cancelled 로. 워커는 살려 둔다(다음 녹음이 엔진을 다시 띄우지 않게) */
  cancel(job) {
    if (this.running !== job) return
    if (job.open && job.id !== undefined) this.pool.post({ type: 'stream-cancel', id: job.id })
    this.finish(job, new SpeechError('cancelled'))
  }

  /** 서비스가 내려간다 — 도는 것은 unavailable 로 끝내고 워커를 내린다 */
  shutdown() {
    this.disposed = true
    if (this.running) this.finish(this.running, new SpeechError('unavailable'))
    this.pool.drop()
  }
}
