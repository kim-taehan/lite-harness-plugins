// 음성 입력에 실을 엔진(sherpa-onnx-node)과 모델(SenseVoiceSmall int8 · Silero VAD)을 build/vendor/voice-input/<타깃>/ 에 갖춘다 — build.mjs 가 부른다.
//   node plugins/voice-input/fetch-speech.mjs <mac-arm64|mac-x64|win-x64>
// 받는 것 · 버전 · 무결성 값은 앱(desktop scripts/fetch-speech.mjs)과 같다. 저장소에는 넣지 않는다(타깃당 풀어서 약 263MB, .gitignore 의 build/).
// 차례: ① 옆 desktop 이 받아 둔 build/vendor/speech/<타깃>(LITECODE_DESKTOP 또는 ../desktop)이 맞으면 그 자리를 그대로 쓴다(263MB 를 복사하지 않는다)
// ② build/vendor/voice-input/<타깃> 이 갖춰져 있으면 그것 ③ 아니면 망 밖에서 거기에 받는다.
// 어느 길이든 런타임은 버전 · 네이티브 파일, 모델은 크기 · sha256 을 대 본 뒤에만 쓴다(받은 tarball 은 박아 둔 sha512 와 댄다).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { runtimePackage, SPEECH_MODELS } from './service/assets.mjs'

/** 동봉할 엔진 — 앱이 실측한 버전 그대로 고정한다 */
const SHERPA_VERSION = '1.13.8'
const SHERPA_NODE = { pkg: 'sherpa-onnx-node', integrity: 'sha512-MsDMBdhLFTZ1GwvcGSSQhnS7g/EA8OMH6IYysCVUOM7j8Icty9KRc0E6YT1A5fWBsZwRfKOeh88QC95aRvS8ag==' }
const TARGETS = {
  'mac-arm64': { platform: 'darwin', arch: 'arm64', integrity: 'sha512-FPNgJMgnWVl/KhRTIhG3KL3A4Om63Rn4YKXc9/uHY7SzLcvqLJLc/h7UBWJwduXvv7K18t5NpxHR6XgXn4sjWw==' },
  'mac-x64': { platform: 'darwin', arch: 'x64', integrity: 'sha512-7BLRpjM6w4f9W46/nmkmq8lEKUayhebvcpslCVQ+6QN2uReYlZEMDZlSpXMjme+hUFrPfRz8P3UNq8ep/4d19g==' },
  'win-x64': { platform: 'win32', arch: 'x64', integrity: 'sha512-oZF1c9VPOKtMwn83Bboc5XSWL+76BRoyB3eUuVnCknBKxwSULZU2Foia9VHWzU+n4I12rPsP6z6H9Rp1hD9o8g==' },
}
const NATIVE = 'sherpa-onnx.node'
const SENSEVOICE = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07'
const MODEL_URLS = {
  'model.int8.onnx': `${SENSEVOICE}/model.int8.onnx`,
  'tokens.txt': `${SENSEVOICE}/tokens.txt`,
  'silero_vad.onnx': 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx',
}

// 모델 CDN(해외)은 연결에 0.4초쯤 걸려 Node 기본(주소마다 250ms)으로는 ETIMEDOUT — 주소마다 5초 (앱과 같다)
setDefaultAutoSelectFamilyAttemptTimeout(5000)

const root = path.resolve(import.meta.dirname, '..', '..')
const fail = (message) => {
  console.error(`✗ ${message}`)
  process.exit(1)
}

/** 그 자리의 런타임 두 패키지 — 이름과 꼭 있어야 하는 파일 */
const packagesOf = (target) => [
  { ...SHERPA_NODE, needs: 'package.json' },
  { pkg: runtimePackage(TARGETS[target].platform, TARGETS[target].arch), integrity: TARGETS[target].integrity, needs: NATIVE },
]

function installed(dir, needs) {
  try {
    return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version === SHERPA_VERSION && existsSync(path.join(dir, needs))
  } catch {
    return false
  }
}

function sha256Of(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

const modelOk = async (file, model) => existsSync(file) && statSync(file).size === model.size && (await sha256Of(file)) === model.sha256

/** dir 이 그 타깃의 런타임 · 모델을 다 갖췄나 — 못 갖춘 것의 목록(비면 갖춤) */
async function missing(dir, target) {
  const lacks = packagesOf(target).filter(({ pkg, needs }) => !installed(path.join(dir, 'node_modules', pkg), needs)).map(({ pkg }) => `node_modules/${pkg}`)
  for (const model of SPEECH_MODELS) if (!(await modelOk(path.join(dir, 'models', model.file), model))) lacks.push(`models/${model.file}`)
  return lacks
}

/** npm tarball 을 받아 박아 둔 integrity 와 대고 dest 에 푼다 */
async function fetchPackage({ pkg, integrity, needs }, dest) {
  if (installed(dest, needs)) return
  const url = `https://registry.npmjs.org/${pkg}/-/${pkg}-${SHERPA_VERSION}.tgz`
  const res = await fetch(url)
  if (!res.ok) fail(`${url} 내려받기 실패 (HTTP ${res.status})`)
  const body = Buffer.from(await res.arrayBuffer())
  const digest = `sha512-${createHash('sha512').update(body).digest('base64')}`
  if (digest !== integrity) fail(`${pkg} 무결성 불일치\n  기대: ${integrity}\n  실제: ${digest}`)
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  const tmp = mkdtempSync(path.join(tmpdir(), 'voice-input-fetch-'))
  try {
    writeFileSync(path.join(tmp, 'pkg.tgz'), body)
    execFileSync('tar', ['-xf', path.join(tmp, 'pkg.tgz'), '-C', dest, '--strip-components', '1'])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  if (!installed(dest, needs)) fail(`${pkg}: ${needs} 이 tarball 에 없습니다`)
  console.log(`  · ${pkg}@${SHERPA_VERSION} 받음`)
}

async function fetchModel(model, dest) {
  if (await modelOk(dest, model)) return
  mkdirSync(path.dirname(dest), { recursive: true })
  const res = await fetch(MODEL_URLS[model.file])
  if (!res.ok || !res.body) fail(`${MODEL_URLS[model.file]} 내려받기 실패 (HTTP ${res.status})`)
  const part = `${dest}.part`
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part))
  if (!(await modelOk(part, model))) {
    rmSync(part, { force: true })
    fail(`${model.file} 크기 · sha256 불일치`)
  }
  renameSync(part, dest)
  console.log(`  · ${model.file} 받음 (sha256 일치)`)
}

/** 타깃의 엔진 · 모델을 갖춘 폴더 — 옆 desktop 의 것이 맞으면 그 자리, 아니면 build/vendor/voice-input/<타깃> 에 갖춘다 */
export async function ensureSpeech(target) {
  if (!TARGETS[target]) fail(`타깃은 ${Object.keys(TARGETS).join(' · ')} 중 하나입니다`)
  const desktop = path.join(process.env.LITECODE_DESKTOP ?? path.join(root, '..', 'desktop'), 'build', 'vendor', 'speech', target)
  if (existsSync(desktop) && (await missing(desktop, target)).length === 0) return desktop
  const dir = path.join(root, 'build', 'vendor', 'voice-input', target)
  if ((await missing(dir, target)).length === 0) return dir
  console.log(`  · ${target}: 받는 중 (sherpa-onnx-node ${SHERPA_VERSION} · SenseVoiceSmall int8 · Silero VAD)`)
  for (const pack of packagesOf(target)) await fetchPackage(pack, path.join(dir, 'node_modules', pack.pkg))
  for (const model of SPEECH_MODELS) await fetchModel(model, path.join(dir, 'models', model.file))
  const lacks = await missing(dir, target)
  if (lacks.length > 0) fail(`${target}: 갖추지 못했습니다 — ${lacks.join(', ')}`)
  return dir
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = await ensureSpeech(process.argv[2])
  console.log(`✓ ${path.relative(root, dir)}`)
}
