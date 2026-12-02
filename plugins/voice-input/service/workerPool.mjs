import { Worker } from 'node:worker_threads'

// 엔진 워커 하나의 수명 — 띄우기 · 뜰 때까지 기다리기 · 죽이기 · 쉬면 내리기. 어떤 요청이 도는지는 모른다(speech.mjs 가 안다).
// desktop 의 src/services/speech/workerPool.ts 를 옮겼다. 다른 점: 앱은 utilityProcess(따로 뜬 프로세스)였고 여기는 worker_threads 다 —
// 서비스는 프로세스를 띄울 길이 없고, 앱 메인 스레드는 멈추지 않는다(추론은 워커 스레드에서). 대신 네이티브 추론이 죽으면 앱도 같이 죽고,
// terminate() 는 도는 네이티브 추론이 끝나야 듣는다(기한 초과 · 취소가 그만큼 늦는다).

/** 일이 없어 이만큼 쉬면 엔진을 내린다(엔진 메모리 0.7~1.0GB — 앱 실측) */
export const IDLE_MS = 5 * 60_000

/** worker_threads 로 엔진 워커를 띄우는 spawn — file: 워커 번들(worker.mjs) 절대 경로. root 는 workerData 로 넘긴다 */
export function threadSpawn(file) {
  return (root, on) => {
    const worker = new Worker(file, { workerData: { root } })
    worker.unref() // 앱이 끝나는 것을 막지 않는다
    worker.on('message', (reply) => on.message(reply))
    worker.on('error', (error) => on.message({ type: 'fatal', message: error instanceof Error ? error.message : String(error) }))
    worker.on('exit', () => on.exit())
    return {
      post: (request) => worker.postMessage(request),
      kill: () => void worker.terminate(),
    }
  }
}

/** spawn 이 돌아오기 전의 자리 채움 */
const STARTING_HANDLE = { post() {}, kill() {} }

export class SpeechWorkerPool {
  /** @param spawn (root, { message(reply), exit() }) → { post(request), kill() }
   *  @param events { reply(reply), dropped(why?), changed() } */
  constructor(spawn, root, events) {
    this.spawn = spawn
    this.root = root
    this.events = events
    this.worker = undefined
    this.idle = undefined
  }

  /** 워커가 있다(뜨는 중이어도) */
  get alive() {
    return this.worker !== undefined
  }

  /** 띄웠지만 아직 ready 가 안 왔다 */
  get starting() {
    return this.worker !== undefined && !this.worker.up
  }

  /** 워커가 떠 있게 한다 — 못 떴으면 사유 */
  ensure() {
    if (this.worker?.up) return Promise.resolve(undefined)
    if (!this.worker) {
      const worker = { up: false, waiters: [], handle: STARTING_HANDLE }
      this.worker = worker
      try {
        worker.handle = this.spawn(this.root, {
          message: (reply) => this.worker === worker && this.onReply(worker, reply),
          exit: () => this.worker === worker && this.drop('engine exited'),
        })
      } catch (error) {
        this.worker = undefined
        return Promise.resolve(error instanceof Error ? error.message : String(error))
      }
      this.events.changed()
    }
    const worker = this.worker
    return new Promise((resolve) => worker.waiters.push(resolve))
  }

  /** 워커에 보낸다 — 워커가 없으면 버린다 */
  post(request) {
    this.worker?.handle.post(request)
  }

  /** 일이 없어져 쉬는 중 — 5분 쉬면 내린다 */
  idleSoon() {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.drop(), IDLE_MS)
    this.idle.unref?.()
  }

  /** 일이 시작돼 내릴 때가 아니다 */
  busy() {
    clearTimeout(this.idle)
  }

  /** 워커를 내린다 — 뜨기를 기다리던 쪽은 why 로 실패하고, 답을 기다리던 요청은 dropped 로 끝난다 */
  drop(why) {
    const worker = this.worker
    if (!worker) return
    this.worker = undefined
    clearTimeout(this.idle)
    try {
      worker.handle.kill()
    } catch {
      // 이미 죽었다
    }
    for (const wake of worker.waiters.splice(0)) wake(why ?? 'engine stopped')
    this.events.dropped(why)
    this.events.changed()
  }

  onReply(worker, reply) {
    if (reply.type === 'ready') {
      worker.up = true
      for (const wake of worker.waiters.splice(0)) wake()
      this.events.changed()
    } else if (reply.type === 'fatal') {
      this.drop(reply.message)
    } else {
      this.events.reply(reply)
    }
  }
}
