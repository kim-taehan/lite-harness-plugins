import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// 엔진 · 모델이 놓인 자리와 그 대조 — 묶는 것은 build.mjs(fetch-speech.mjs 가 받은 것), 읽는 것은 워커. desktop 의 src/services/speech/assets.ts 를 옮겼다.
//   <플러그인 폴더>/node_modules/sherpa-onnx-node/                (JS 껍데기)
//   <플러그인 폴더>/node_modules/sherpa-onnx-<platform>-<arch>/   (sherpa-onnx.node + onnxruntime)
//   <플러그인 폴더>/models/{model.int8.onnx, tokens.txt, silero_vad.onnx}

/** 모델 셋 — **fetch-speech.mjs 의 MODELS 와 같아야 한다**(시험이 두 곳을 댄다). 앱(desktop scripts/fetch-speech.mjs)과 같은 파일이다.
 *  SenseVoiceSmall int8 · 토큰은 csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17 @ 2365baea, VAD 는 csukuangfj/vad @ fba88cd2 */
export const SPEECH_MODELS = [
  { file: 'model.int8.onnx', size: 239233841, sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
  { file: 'tokens.txt', size: 315894, sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' },
  { file: 'silero_vad.onnx', size: 1807522, sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28' },
]

/** 네이티브 패키지 이름 — sherpa-onnx-node 가 이 이름으로 찾는다(win32 는 win) */
export function runtimePackage(platform, arch) {
  return `sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}`
}

/** 엔진 · 모델이 다 있고 모델이 받은 그대로인가 — { ok: true } | { ok: false, reason: 'missing' | 'mismatch', file }.
 *  런타임은 있는지만(묶을 때 버전을 댔다), 모델은 크기 → sha256. 239MB 를 읽으니 처음 받아쓸 때 한 번만 돈다(던지지 않는다) */
export async function checkSpeechAssets(root, { platform = process.platform, arch = process.arch, models = SPEECH_MODELS } = {}) {
  for (const file of [path.join('node_modules', 'sherpa-onnx-node', 'package.json'), path.join('node_modules', runtimePackage(platform, arch), 'sherpa-onnx.node')]) {
    if (!(await size(path.join(root, file)))) return { ok: false, reason: 'missing', file }
  }
  for (const model of models) {
    const file = path.join('models', model.file)
    const bytes = await size(path.join(root, file))
    if (bytes === undefined) return { ok: false, reason: 'missing', file }
    if (bytes !== model.size) return { ok: false, reason: 'mismatch', file }
    const digest = await sha256(path.join(root, file)).catch(() => undefined)
    if (digest === undefined) return { ok: false, reason: 'missing', file }
    if (digest !== model.sha256) return { ok: false, reason: 'mismatch', file }
  }
  return { ok: true }
}

async function size(file) {
  const stat = await fs.promises.stat(file).catch(() => undefined)
  return stat?.isFile() ? stat.size : undefined
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}
