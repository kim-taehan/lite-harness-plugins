// [연결 확인] 도구 server_status (#1232) — 앱이 설정 폼 · 설정 페이지의 [연결 확인] 에서 인자 없이 부르고, 돌려준 글을 그대로 보인다.
// 연결마다 한 줄 `<이름>: 연결됨 — <붙는 곳> (Nms)` · `<이름>: 실패 — <이유>` · `<이름>: 연결 정보가 모자랍니다 — 비어 있는 칸: …`.
// settings.html 이 이 모양을 연결 이름으로 나눠 목록 줄에 보인다. litecode manifest 의 settingsCheck 라 AI 목록에는 올라가지 않는다

import type { Tool } from './tools.ts'

/** 접속에 꼭 있어야 하는 칸 — plugin.json settings 의 label 과 같은 글(연결 번호 없이) */
const LABELS: Record<string, string> = { host: '호스트', service: '서비스 이름', user: '아이디' }

/** 확인할 연결 하나 */
export interface StatusCheck {
  name: string
  /** 비어 있는 칸 키 (connect.ts ConnectionSlot.missing — 연결 2~ 는 conn<N>_ 이 붙는다) */
  missing: readonly string[]
  /** 붙는 곳 — 비밀번호 없이 (connect.ts connectionTarget) */
  target: string
  /** DB 에 한 번 붙어 본다 — 안 되면 던진다 */
  ping: () => Promise<unknown>
}

export interface StatusInput {
  checks: readonly StatusCheck[]
  /** 연결과 상관없는 설정 문제(이름 겹침 등) — 있으면 실패 */
  problems?: readonly string[]
  /** 오류 글의 비밀번호 지우기 */
  redact: (text: string) => string
}

const label = (key: string): string => LABELS[key.replace(/^conn\d+_/, '')] ?? key

async function line(check: StatusCheck, redact: (text: string) => string): Promise<{ text: string; ok: boolean }> {
  if (check.missing.length > 0) return { text: `${check.name}: 연결 정보가 모자랍니다 — 비어 있는 칸: ${check.missing.map(label).join(' · ')}`, ok: false }
  const started = Date.now()
  try {
    await check.ping()
    return { text: `${check.name}: 연결됨 — ${check.target} (${Date.now() - started}ms)`, ok: true }
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error)).split('\n')[0]?.trim()
    return { text: `${check.name}: 실패 — ${check.target}: ${message || '알 수 없는 오류'}`, ok: false }
  }
}

export function serverStatusTool(input: StatusInput): Tool {
  return {
    name: 'server_status',
    description: 'Connection check for the litecode settings form; not useful to the assistant.',
    inputSchema: { type: 'object', properties: {} },
    async run() {
      // 연결마다 따로 붙으므로 함께 확인한다 — 하나가 느려도 나머지 결과는 기다린다
      const lines = await Promise.all(input.checks.map((check) => line(check, input.redact)))
      const problems = input.problems ?? []
      const text = [...problems, ...lines.map((result) => result.text)].join('\n')
      return problems.length > 0 || lines.some((result) => !result.ok) ? { text, isError: true } : { text }
    },
  }
}
