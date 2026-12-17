import { checkSpeechAssets } from './assets.mjs'
import { NOTICE, TITLE } from './messages.mjs'
import { Speech } from './speech.mjs'
import { VoiceInput } from './voice.mjs'
import { processSpawn } from './workerPool.mjs'

// 음성 입력 서비스 — 입력창 버튼(host.composer)을 올리고, 누르면 마이크(host.microphone)를 열어 받아쓰고, 글을 지금 보는 대화에 넣거나 보낸다
// (chat.compose 의 target 'current' — 마이크가 열린 동안과 닫힌 뒤 30초만 된다, desktop #2820).
// 받아쓰기 엔진은 앱 밖 별도 프로세스(worker.mjs, host.process.fork — desktop #2823)에서 돈다 — 서비스는 앱 메인 프로세스 안이라 추론을 여기서 돌리면 앱이 멈춘다.
// 엔진 · 모델(약 263MB)은 플러그인 폴더(host.dir)에 실려 있다(build.mjs).

const BUTTON = 'mic'

/** 설정 칸(plugin.json settings)의 고른 글 → 엔진 언어 힌트. 비어 있으면 한국어 — 앱은 화면 언어를 썼지만 플러그인은 화면 언어를 모른다.
 *  자동은 한국어를 일본어로 볼 때가 있다(앱 실측 합성 음성 1/5) */
const LANGUAGES = { 자동: 'auto', 한국어: 'ko', 영어: 'en', 일본어: 'ja', 중국어: 'zh' }
const DEFAULT_LANGUAGE = 'ko'

/** 설정 값 → { autoSend, language } — 음성 대화는 비어 있으면 켬(앱과 같다) */
export function readSettings(values) {
  return { autoSend: values?.autoSend !== '끄기', language: LANGUAGES[values?.language] ?? DEFAULT_LANGUAGE }
}

/** 버튼 툴팁 */
export function titleOf({ phase, autoSend, countdown, sending }) {
  if (phase === 'requesting') return TITLE.requesting
  if (phase === 'transcribing') return sending ? TITLE.sending : TITLE.transcribing
  if (phase === 'recording') return !autoSend ? TITLE.dictating : countdown ? TITLE.countdown : TITLE.listening
  return autoSend === false ? TITLE.idleDictate : TITLE.idleChat
}

/** 알림 한 줄 — 모르는 코드는 "받아쓰지 못했습니다" */
export function noticeText({ key, code }) {
  const text = NOTICE[key] ?? NOTICE.failed
  return code ? `${text} (${code})` : text
}

/** deps: 시험이 엔진 워커 · 파일 대조를 바꾼다 — spawn(root, on) · check(root) */
export function createVoiceService(deps = {}) {
  return (host) =>
    class VoiceInputService extends host.Service {
      constructor(ctx) {
        super(ctx)
        const log = ctx.logger('voice-input')
        if (!host.composer || !host.microphone || !host.process) {
          log.warn('이 앱에는 입력창 버튼 · 마이크 · 별도 프로세스 자리가 없습니다 — 앱을 업데이트해야 씁니다')
          return
        }
        const speech = new Speech({
          spawn: deps.spawn ?? processSpawn((script) => host.process.fork(script)),
          root: host.dir,
          check: deps.check ?? checkSpeechAssets,
        })
        let idleAutoSend
        const voice = new VoiceInput({
          speech,
          microphone: host.microphone,
          // 보내기는 그 글만 보내고(입력창의 글 · 첨부는 그대로), 넣기는 커서 자리에 끼운다
          compose: (text, send, directory) => host.call('chat.compose', { text, target: 'current', ...(send ? { send: true } : { insert: 'cursor' }) }, { directory }),
          notify: (notice) => {
            host.call('panel.notify', { title: noticeText(notice), level: notice.tone === 'error' ? 'error' : 'info' }).catch((error) => log.warn('알림을 못 냈습니다', error?.code))
          },
          // live 를 모르는 옛 앱은 그 칸을 무시한다 — 버튼 · 툴팁은 그대로 바뀐다
          changed: (view) => host.composer.update(BUTTON, { active: view.phase !== 'idle', live: view.live, title: titleOf({ ...view, autoSend: view.autoSend ?? idleAutoSend }) }),
        })
        /** 누를 때마다 설정과 지금 대화를 읽는다 — 설정을 바꾸면 다음 녹음부터 */
        const load = async (directory) => {
          const settings = readSettings(await host.settings().catch(() => ({})))
          idleAutoSend = settings.autoSend
          const current = directory === undefined ? null : await host.call('chat.current', {}, { directory }).catch(() => null)
          return { ...settings, ...(current?.conversationId && { conversationId: current.conversationId }) }
        }
        // 마이크가 열릴 때까지(권한 창) 기다리지 않고 바로 답한다 — 결과는 버튼 모양 · 알림으로 보인다
        this.expose('toggle', (_params, { directory }) => void voice.toggle(directory, () => load(directory)))
        ctx.on('chat.turnEnded', (event) => voice.turnEnded(event))
        host.composer.register({ id: BUTTON, icon: 'icons/mic.svg', title: TITLE.idleChat, action: 'toggle' })
        ctx.effect(() => () => {
          voice.dispose()
          speech.shutdown()
        })
      }
    }
}

export default createVoiceService()
