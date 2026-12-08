// 음성 입력 묶기 — `node plugins/voice-input/build.mjs --platform <darwin-arm64|darwin-x64|win32-x64>` → build/voice-input-<platform>.zip
// --dir: zip 대신 같은 내용을 build/voice-input/ 폴더로 낸다 — 앱의 개발 모드에서 이 폴더를 연결한다(--platform 이 없으면 이 PC 의 것)
// 서비스(service/index.mjs)는 service.mjs, 엔진 워커(worker/index.mjs)는 worker.mjs 한 파일로 묶는다. 엔진(sherpa-onnx-node, 네이티브라 플랫폼마다 다르다)과
// 모델(약 241MB)은 묶지 않고 fetch-speech.mjs 가 찾은 폴더에서 node_modules/ · models/ 로 그대로 싣는다(워커가 host.dir 에서 createRequire 로 읽는다).
// 263MB 를 복사하지 않도록 그 파일들은 **하드 링크**로 놓는다(같은 디스크가 아니면 복사) — 앱에는 보통 파일로 보인다. 스테이징 폴더는 어느 길로 끝나든 지운다.
// zip 에는 plugin.json · icons/ · service.mjs · worker.mjs · node_modules/ · models/
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { ensureSpeech } from './fetch-speech.mjs'

/** release 의 --platform(Node 의 process.platform-arch) → 엔진 타깃(앱 electron-builder 이름) */
const TARGETS = { 'darwin-arm64': 'mac-arm64', 'darwin-x64': 'mac-x64', 'win32-x64': 'win-x64' }

const here = import.meta.dirname
const root = path.resolve(here, '..', '..')
const dir = process.argv.includes('--dir')
const at = process.argv.indexOf('--platform')
const platform = at === -1 ? (dir ? `${process.platform}-${process.arch}` : undefined) : process.argv[at + 1]
const target = TARGETS[platform]
if (target === undefined) {
  console.error(`--platform 이 필요합니다 (${Object.keys(TARGETS).join(' · ')})`)
  process.exit(1)
}

/** src 폴더를 dest 에 하드 링크로 놓는다 — 다른 디스크면 복사 */
function linkTree(src, dest) {
  mkdirSync(dest, { recursive: true })
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name)
    const to = path.join(dest, entry.name)
    if (entry.isDirectory()) linkTree(from, to)
    else if (entry.isFile()) {
      try {
        linkSync(from, to)
      } catch (error) {
        if (error.code !== 'EXDEV') throw error
        copyFileSync(from, to)
      }
    }
  }
}

const vendor = await ensureSpeech(target)
const buildDir = path.join(root, 'build')
mkdirSync(buildDir, { recursive: true })
// 스테이징은 build/ 안에 둔다 — 엔진 폴더와 같은 디스크라 하드 링크가 된다
const stage = mkdtempSync(path.join(buildDir, '.voice-input-'))
const out = path.join(buildDir, dir ? 'voice-input' : `voice-input-${platform}.zip`)
try {
  for (const [entry, outfile] of [
    ['service/index.mjs', 'service.mjs'],
    ['worker/index.mjs', 'worker.mjs'],
  ]) {
    await build({ entryPoints: [path.join(here, entry)], outfile: path.join(stage, outfile), bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'warning' })
  }
  for (const name of ['plugin.json', 'icons']) cpSync(path.join(here, name), path.join(stage, name), { recursive: true })
  for (const name of ['node_modules', 'models']) linkTree(path.join(vendor, name), path.join(stage, name))
  rmSync(out, { recursive: true, force: true })
  if (dir) renameSync(stage, out)
  else execFileSync('zip', ['-qry', '-1', out, '.'], { cwd: stage })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
console.log(`✓ ${path.relative(root, out)} (${platform}, 엔진: ${path.relative(root, vendor)})`)
