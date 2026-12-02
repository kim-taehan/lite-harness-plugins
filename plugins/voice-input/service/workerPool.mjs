// 엔진 프로세스 하나의 수명 — 띄우기 · 뜰 때까지 기다리기 · 죽이기 · 쉬면 내리기. 어떤 요청이 도는지는 모른다(speech.mjs 가 안다).
// desktop 의 src/services/speech/workerPool.ts 를 옮겼다. 엔진은 앱 밖 별도 프로세스(host.process.fork — Electron utilityProcess, desktop #2823)에서 돈다:
// 네이티브 추론이 죽어도 앱은 그대로고, kill 은 도는 추론을 기다리지 않는다.

/** 일이 없어 이만큼 쉬면 엔진을 내린다(엔진 메모리 0.7~1.0GB — 앱 실측) */
export const IDLE_MS = 5 * 60_000

/** host.process.fork 로 엔진 프로세스(worker.mjs — 플러그인 폴더 맨 위)를 띄우는 spawn. fork 는 비동기라 뜨기 전에 온 요청은 쥐었다가 보낸다.
 *  못 띄우면(process-limit 등) fatal 로 알린다 — 풀이 내리고 다음 요청 때 다시 띄운다 */
export function processSpawn(fork) {
  return (_root, on) => {
    let child
    let killed = false
    const queued = []
    fork('worker.mjs').then(
      (started) => {
        if (killed) return started.kill()
        child = started
        child.onMessage((reply) => on.message(reply))
        child.onExit(() => on.exit())
        for (const request of queued.splice(0)) child.post(request)
      },
      (error) => on.message({ type: 'fatal', message: error?.code ?? (error instanceof Error ? error.message : String(error)) }),
    )
    return {
      post: (request) => (child ? child.post(request) : queued.push(request)),
      kill: () => {
        killed = true
        child?.kill()
      },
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
