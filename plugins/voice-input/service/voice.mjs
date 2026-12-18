import { MAX_SECONDS, rms } from '../engine/audio.mjs'

// 녹음 한 번의 흐름 — 누르면 마이크를 열고 받아쓰기 스트림에 흘리고, 다시 누르면 들은 글을 입력창에 넣는다. desktop 의 renderer/VoiceInput.tsx ·
// voiceView.ts 의 동작을 옮겼다(화면 대신 입력창 버튼의 툴팁 · 눌림과 앱 알림으로 보인다).
// - 음성 대화(설정 autoSend, 기본 켬 — 앱과 같다): 말을 멈추면(엔진의 VAD 가 꺼지고 silentMs 가 차면) 카운트다운 뒤 받아쓴 글**만** 보낸다. 카운트다운 중에
//   다시 말하면 이어서 듣는다. 보낼 때 마이크는 그대로 두고 스트림만 닫아 글을 받고 새 스트림을 연다(그사이 조각은 쥐었다가 새 스트림에) — 답이 오는 동안에도 듣는다.
//   `/` · `!` 로 시작하는 말은 보내지 않고 입력창에 넣고 끈다. 그 대화의 턴이 실패 · 중지로 끝나면 끈다. 받아쓰기 상한(120초) 전에 스트림만 다시 연다.
// - 받아쓰기(autoSend 끔): 다시 누를 때까지 듣고 받아쓴 글을 입력창에 넣는다. 120초에 스스로 멈춘다.
// - 끄기(다시 누름)는 어느 쪽이든 들은 글을 입력창에 남긴다.

/** 말을 멈추고 이만큼 조용하면 보낸다 */
export const VOICE_CHAT_SILENCE_MS = 1200
/** 엔진의 VAD 가 꺼지기까지의 무음 — 워커의 minSilenceDuration 0.5초 */
export const VAD_OFF_MS = 500
/** VAD 가 꺼진 뒤의 카운트다운 — 다시 말하면 VAD 가 약 0.3초 뒤에 켜지므로 실제 여유는 약 0.9초 */
export const VOICE_CHAT_COUNTDOWN_MS = VOICE_CHAT_SILENCE_MS - VAD_OFF_MS
/** 받아쓰기 한 번의 상한(120초) 전에 스트림을 닫고 다시 연다 */
export const VOICE_CHAT_REOPEN_MS = (MAX_SECONDS - 10) * 1000
/** 다시 열 때 지금 소리가 이보다 크면(말하는 중) 2초 미룬다 — RMS, 보통 말소리는 0.1 안팎 */
export const RESTREAM_MIN_LEVEL = 0.03
export const RESTREAM_DEFER_MS = 2000

/** 말 끝 카운트다운의 남은 시간 — VAD 가 꺼졌고 받아쓴 글이 있을 때만. 이미 지난 무음만큼 짧다. 아직 말하는 중이거나 들은 글이 없으면 undefined */
export function countdownLeft(partial) {
  if (partial.speaking || partial.tentative !== '' || partial.final.trim() === '') return undefined
  return Math.max(0, VOICE_CHAT_COUNTDOWN_MS - partial.silentMs)
}

/** 지금 대화에 넣지 · 보내지 못한 까닭 중 따로 알리는 것 (chat.compose target 'current') */
const COMPOSE_FAILURES = ['no-conversation', 'read-only', 'not-ready']

/** 대화 턴이 끝난 결과 → 멈출 사유(알림 키) */
function turnStopReason(outcome) {
  return outcome === 'failed' ? 'turnFailed' : outcome === 'interrupted' ? 'turnInterrupted' : undefined
}

/** 입력창 위에 보일 받아쓴 글 — 확정 글과 임시 글. 들은 글이 없으면(보내는 중 · 끝남 · 다시 연 뒤) null 로 지운다. 누른 프로젝트의 대화에서만 보인다 */
function liveOf(active) {
  const { final, tentative } = active?.live ?? { final: '', tentative: '' }
  if (final === '' && tentative === '') return null
  return { text: final, tentative, ...(active.directory !== undefined && { directory: active.directory }) }
}

export class VoiceInput {
  /**
   * @param deps.speech      Speech (speech.mjs)
   * @param deps.microphone  host.microphone
   * @param deps.compose     (text, send, directory) → Promise — 입력창에 넣기(send false) · 보내기(send true)
   * @param deps.notify      ({ tone: 'info' | 'error', key, code? }) — 앱 알림으로 낸다
   * @param deps.changed     (view) — 버튼 모양을 다시 그린다. view: { phase, autoSend?, countdown, sending, live }
   */
  constructor({ speech, microphone, compose, notify, changed }) {
    this.speech = speech
    this.microphone = microphone
    this.compose = compose
    this.notify = notify
    this.changed = changed
    /** idle · requesting(마이크를 여는 중) · recording · transcribing(받아쓰는 중 — 음성 대화는 보내는 중, 마이크는 열려 있다) */
    this.phase = 'idle'
    this.flight = undefined
    this.runs = 0
  }

  /** 버튼 — 꺼져 있으면 시작하고, 켜져 있으면 끈다(들은 글은 입력창에) */
  toggle(directory, load) {
    if (this.flight) this.endChat()
    else return this.start(directory, load)
  }

  /** 그 대화의 턴이 끝났다 — 음성 대화 중 실패 · 중지면 멈춘다(들은 글은 입력창에). 잘 끝나면 그대로 듣는다 */
  turnEnded({ conversationId, outcome }) {
    const active = this.flight
    if (!active?.autoSend || active.conversationId === undefined || active.conversationId !== conversationId) return
    const reason = turnStopReason(outcome)
    if (reason) this.endChat({ tone: outcome === 'interrupted' ? 'info' : 'error', key: reason })
  }

  /** 시작 — load() 가 설정 { autoSend, language, conversationId? } 을 준다 */
  async start(directory, load) {
    if (this.flight) return
    if (this.speech.unavailable) return this.notify({ tone: 'error', key: 'unavailable' })
    const active = { run: ++this.runs, directory, held: [], level: 0 }
    this.flight = active
    this.show('requesting')
    Object.assign(active, await load())
    if (this.flight !== active) return
    this.speech.verify() // 파일 대조를 마이크 여는 동안 시작한다
    try {
      await this.microphone.start((samples) => this.onChunk(active, samples), directory === undefined ? undefined : { directory })
    } catch (error) {
      return this.fail(active, error?.code)
    }
    if (this.flight !== active) return this.microphone.stop() // 여는 사이 껐다
    if (!this.openStream(active)) return
    active.since = Date.now()
    this.arm(active)
    this.show('recording')
  }

  /** 받아쓰기 스트림을 열고 쥔 조각을 흘린다 — 못 열면 끝낸다(false) */
  openStream(active) {
    let stream
    try {
      stream = this.speech.openStream(active.language, (partial) => {
        if (this.flight === active && active.stream === stream) this.listen(active, partial)
      })
    } catch (error) {
      this.fail(active, error?.code)
      return false
    }
    active.stream = stream
    // 스트림이 스스로 죽었다(엔진 종료 · 기한) — 녹음을 멈추고 알린다. 정지 · 다시 열기로 놓은 스트림이면 그쪽이 다룬다
    stream.done.catch((error) => {
      if (active.stream === stream) this.fail(active, error?.code)
    })
    for (const samples of active.held.splice(0)) this.write(stream, samples)
    return true
  }

  write(stream, samples) {
    try {
      stream.write(samples)
    } catch {
      // 모양이 틀린 조각은 버린다
    }
  }

  onChunk(active, samples) {
    if (this.flight !== active || !(samples instanceof Float32Array)) return
    active.level = rms(samples)
    if (active.stream === undefined) active.held.push(samples)
    else this.write(active.stream, samples)
  }

  /** 음성 대화는 상한 전에 스트림을 다시 열고, 받아쓰기는 상한에 멈춘다 */
  arm(active) {
    clearTimeout(active.timer)
    active.timer = active.autoSend
      ? setTimeout(() => this.reopen(active), VOICE_CHAT_REOPEN_MS)
      : setTimeout(() => this.flight === active && this.endChat({ tone: 'info', key: 'dictateLimit' }), MAX_SECONDS * 1000)
  }

  /** 음성 대화 — 상한 전에 스트림만 닫고 새로 연다(마이크는 그대로). 들은 글이 있으면 입력창에 넣고 끈다 */
  reopen(active) {
    if (this.flight !== active || active.stopping || active.stream === undefined || active.countdown !== undefined) return // 카운트다운이면 곧 보낸다
    if (active.level >= RESTREAM_MIN_LEVEL) {
      // 한 발화 도중이면 그 앞 소리가 옛 스트림에 묻힌다 — 2초 미뤄 다시 본다
      active.timer = setTimeout(() => this.reopen(active), RESTREAM_DEFER_MS)
      return
    }
    if (active.live && (active.live.speaking || active.live.final.trim() !== '' || active.live.tentative !== '')) return this.endChat({ tone: 'error', key: 'tooLong' })
    const old = active.stream
    active.stream = undefined
    active.live = undefined
    old.cancel()
    if (this.openStream(active)) this.arm(active)
  }

  /** 음성 대화 — 말 끝이면 카운트다운을 걸고(끝나면 보낸다), 다시 말하면 거둔다 */
  listen(active, partial) {
    const before = active.live
    active.live = partial
    // 조각(0.1초)마다 오지만 글이 바뀔 때만 다시 그린다
    if ((before?.final ?? '') !== partial.final || (before?.tentative ?? '') !== partial.tentative) this.show(this.phase)
    if (!active.autoSend || active.stopping) return
    const left = countdownLeft(partial)
    if (left === undefined) {
      if (active.countdown === undefined) return
      clearTimeout(active.countdown)
      active.countdown = undefined
      this.show('recording')
    } else if (active.countdown === undefined) {
      active.countdown = setTimeout(() => void this.utter(active), left)
      this.show('recording')
    }
  }

  /** 음성 대화 — 말 끝. 마이크는 그대로 두고 지금 스트림만 닫아 받아쓴 글을 보낸다. 보낼 수 없거나 그사이 껐으면 입력창에 넣고 끈다 */
  async utter(active) {
    if (this.flight !== active || active.stopping || active.sending || active.stream === undefined) return
    active.sending = true
    clearTimeout(active.timer)
    clearTimeout(active.countdown)
    active.countdown = undefined
    const old = active.stream
    active.stream = undefined
    active.live = undefined
    this.show('transcribing')
    let reply
    try {
      reply = await old.stop() // 남은 말소리 구간까지 확정한 글
    } catch (error) {
      return this.fail(active, error?.code)
    }
    if (this.flight !== active) return
    active.sending = false
    const said = reply.text
    if (!active.keep && said.trim() !== '') {
      // `/` · `!` 로 시작하는 말이 명령 · 셸로 실행되지 않게
      if (/^\s*[/!]/.test(said)) active.keep = { notice: { tone: 'error', key: 'trigger' } }
      else this.deliver(active, said.trim(), true)
    }
    if (active.keep) {
      this.release(active)
      return said.trim() === '' ? this.done(active, active.keep.notice) : this.place(active, said)
    }
    this.show('recording')
    if (this.openStream(active)) this.arm(active)
  }

  /** 끈다 — 듣는 중 · 보내는 중이면 들은 글을 입력창에 넣고, 아니면 마이크만 놓는다. notice: 남길 사유 */
  endChat(notice) {
    const active = this.flight
    if (active?.sending) {
      active.keep = notice ? { notice } : {} // 받는 중인 글은 보내지 않고 입력창에(utter)
      return
    }
    if (active?.since !== undefined) {
      active.keep = notice ? { notice } : {}
      void this.finish(active) // 이미 정지 중이면 그 답이 keep 의 사유를 남긴다
      return
    }
    if (active) {
      this.flight = undefined
      this.release(active)
    }
    this.show('idle')
    if (notice) this.notify(notice)
  }

  async finish(active) {
    if (this.flight !== active || active.stopping || active.since === undefined) return
    active.stopping = true
    clearTimeout(active.timer)
    clearTimeout(active.countdown)
    this.show('transcribing')
    this.microphone.stop()
    const stream = active.stream
    if (stream === undefined) return this.done(active, active.keep?.notice) // 스트림을 다시 여는 사이
    let reply
    try {
      reply = await stream.stop()
    } catch (error) {
      return this.fail(active, error?.code)
    }
    if (this.flight !== active) return
    if (reply.text.trim() === '') return this.done(active, active.keep?.notice)
    this.place(active, reply.text)
  }

  /** 받아쓴 글을 입력창에 넣고 끝낸다 */
  place(active, said) {
    this.deliver(active, said.trim(), false)
    this.done(active, active.keep?.notice)
  }

  deliver(active, text, send) {
    Promise.resolve(this.compose(text, send, active.directory)).catch((error) => {
      const code = error?.code
      this.notify(COMPOSE_FAILURES.includes(code) ? { tone: 'error', key: code } : { tone: 'error', key: 'compose', code })
    })
  }

  done(active, notice) {
    if (this.flight === active) this.flight = undefined
    this.show('idle')
    if (notice) this.notify(notice)
  }

  /** 실패로 끝낸다 — code 는 받아쓰기(SpeechError) · 마이크 · host.call 의 코드. 취소와 microphone-*(앱이 같은 문구로 알린다)는 알리지 않는다 */
  fail(active, code) {
    if (this.flight !== active) return
    this.flight = undefined
    this.release(active)
    this.show('idle')
    if (code === 'cancelled' || (typeof code === 'string' && code.startsWith('microphone-'))) return
    this.notify({ tone: 'error', key: code === undefined ? 'failed' : code })
  }

  /** 마이크와 스트림을 놓는다 */
  release(active) {
    clearTimeout(active.timer)
    clearTimeout(active.countdown)
    this.microphone.stop()
    active.stream?.cancel()
    active.stream = undefined
  }

  /** 서비스가 내려간다 — 들은 글은 버린다 */
  dispose() {
    const active = this.flight
    this.flight = undefined
    if (active) this.release(active)
    this.phase = 'idle'
  }

  show(phase) {
    this.phase = phase
    const active = this.flight
    this.changed({ phase, autoSend: active?.autoSend, countdown: active?.countdown !== undefined, sending: active?.sending === true, live: liveOf(active) })
  }
}
