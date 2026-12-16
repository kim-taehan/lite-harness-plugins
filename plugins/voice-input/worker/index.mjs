import { createRequire } from 'node:module'
import path from 'node:path'
import { SAMPLE_RATE } from '../engine/audio.mjs'
import { speechEngine } from '../engine/stream.mjs'

// 받아쓰기 엔진 프로세스 — 서비스가 host.process.fork 로 띄운다(Electron utilityProcess, build.mjs 가 worker.mjs 한 파일로 묶어 설치 폴더 맨 위에 둔다).
// 추론은 동기라 서비스(앱 메인 프로세스)에서 돌리면 앱이 멈춘다. 주고받기는 process.parentPort, 설치 폴더(host.dir)는 이 파일이 있는 폴더다. sherpa-onnx-node 는 번들에 넣지 않고 그 폴더의 node_modules 에 실려 있어 createRequire 로 읽는다(N-API prebuilt).
// 구성은 앱 electron/speechWorker.ts 와 같다: SenseVoice(ITN — 숫자를 아라비아 숫자로) + Silero VAD(문턱 0.5 · 무음 0.5초 · 말 0.25초 · 조각 최대 30초 · 창 512), CPU 스레드 2.
// 메시지마다 하는 일은 engine/stream.mjs speechEngine 에 있다 — 여기는 sherpa 를 읽어 끼울 뿐이다.

const THREADS = 2
const port = process.parentPort

function boot(root) {
  const sherpa = createRequire(path.join(root, 'package.json'))('sherpa-onnx-node')
  const model = (file) => path.join(root, 'models', file)
  // 언어 힌트는 인식기 설정에 박힌다 — 언어가 바뀌면 인식기를 다시 만든다(설정을 바꿨을 때뿐, 0.5초)
  const recognizerFor = (language) =>
    new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        senseVoice: { model: model('model.int8.onnx'), language, useInverseTextNormalization: 1 },
        tokens: model('tokens.txt'),
        numThreads: THREADS,
        provider: 'cpu',
        debug: 0,
      },
    })
  const vad = new sherpa.Vad(
    {
      sileroVad: { model: model('silero_vad.onnx'), threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, maxSpeechDuration: 30, windowSize: 512 },
      sampleRate: SAMPLE_RATE,
      numThreads: THREADS,
      provider: 'cpu',
      debug: 0,
    },
    31.5,
  )
  let current
  const recognizerOf = (language) => {
    if (current?.language !== language) current = { language, recognizer: recognizerFor(language) }
    return current.recognizer
  }
  return speechEngine({
    vad,
    prepare: (language) => void recognizerOf(language),
    recognize(language, samples) {
      const recognizer = recognizerOf(language)
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples })
      recognizer.decode(stream)
      return recognizer.getResult(stream).text
    },
  })
}

try {
  const started = performance.now()
  const engine = boot(import.meta.dirname)
  port.on('message', ({ data }) => {
    const reply = engine(data)
    if (reply) port.postMessage(reply)
  })
  port.postMessage({ type: 'ready', loadMs: Math.round(performance.now() - started) })
} catch (error) {
  // 서비스가 fatal 을 받으면 이 프로세스를 끈다
  port.postMessage({ type: 'fatal', message: error instanceof Error ? error.message : String(error) })
}
