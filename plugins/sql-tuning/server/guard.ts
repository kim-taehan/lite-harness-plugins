// 문장 검사 (#1051) — explain · runtime_plan · query 에 넣을 SQL 은 한 문장이고 읽기(SELECT/WITH)여야 한다.
// 주석과 문자열 안의 글자는 빼고 본다. 이 검사를 빠져나가도 DB 쪽 읽기 전용 트랜잭션이 쓰기를 막는다 — 둘째 담

export type GuardResult = { ok: true; sql: string } | { ok: false; reason: string }

/** 읽기 문장에 나오면 안 되는 낱말 — DML · DDL · 트랜잭션 · SELECT INTO · FOR UPDATE(잠금) */
const FORBIDDEN = ['insert', 'update', 'delete', 'merge', 'truncate', 'drop', 'alter', 'create', 'grant', 'revoke', 'call', 'execute', 'exec', 'begin', 'commit', 'rollback', 'lock', 'into', 'copy', 'vacuum', 'analyze', 'refresh', 'set']

/** 주석 · 문자열 · 따옴표 이름을 공백으로 바꾼 글 — 낱말 검사용 (길이는 그대로) */
export function blankLiterals(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const rest = sql.slice(i)
    let end = -1
    if (rest.startsWith('--')) end = sql.indexOf('\n', i) === -1 ? sql.length : sql.indexOf('\n', i)
    else if (rest.startsWith('/*')) end = sql.indexOf('*/', i + 2) === -1 ? sql.length : sql.indexOf('*/', i + 2) + 2
    else if (sql[i] === "'" || sql[i] === '"') {
      const quote = sql[i]!
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === quote && sql[j + 1] === quote) j += 2
        else if (sql[j] === quote) break
        else j++
      }
      end = Math.min(j + 1, sql.length)
    }
    if (end === -1) {
      out += sql[i]
      i++
    } else {
      out += sql.slice(i, end).replace(/[^\n]/g, ' ')
      i = end
    }
  }
  return out
}

export function checkReadOnly(input: unknown): GuardResult {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, reason: 'sql is empty.' }
  let sql = input.trim()
  const blank = blankLiterals(sql)
  // 끝의 ; 하나는 뗀다 — 그 밖의 ; 는 여러 문장
  const lastSemi = blank.trimEnd().endsWith(';') ? blank.trimEnd().length - 1 : -1
  if (lastSemi !== -1) sql = sql.slice(0, lastSemi).trimEnd()
  const body = lastSemi !== -1 ? blank.slice(0, lastSemi) : blank
  if (body.includes(';')) return { ok: false, reason: 'Only one statement is allowed.' }
  const words = body.toLowerCase().match(/[a-z_][a-z0-9_$#]*/g) ?? []
  if (words[0] !== 'select' && words[0] !== 'with') return { ok: false, reason: 'Only SELECT or WITH queries are allowed.' }
  const bad = words.find((word) => FORBIDDEN.includes(word))
  if (bad) return { ok: false, reason: `"${bad.toUpperCase()}" is not allowed — only read-only queries.` }
  return { ok: true, sql }
}

/** 오류 글에서 접속 주소의 비밀번호를 지운다 */
export function redact(text: string, databaseUrl?: string): string {
  let out = text.replace(/(\w+:\/\/[^:/@\s]+:)[^@\s]+@/g, '$1***@')
  if (databaseUrl) {
    try {
      const password = decodeURIComponent(new URL(databaseUrl).password)
      if (password) out = out.split(password).join('***')
    } catch {
      // 주소가 아니면 위의 일반 규칙만
    }
  }
  return out
}

/** 그 SQL 에 실제로 나오는 바인드만 — compare 는 원래 · 후보 쿼리에 같은 값 묶음을 주지만 둘의 자리가 다를 수 있다.
 *  이름 바인드(:name)는 나오는 이름만(대소문자 무시), 배열은 자리 수만큼 앞에서부터. 드라이버가 넘긴 객체를 바꾸므로 늘 새 객체로 */
export function bindsFor(sql: string, binds: unknown[] | Record<string, unknown> | undefined): unknown[] | Record<string, unknown> | undefined {
  if (binds === undefined) return undefined
  const blank = blankLiterals(sql)
  if (Array.isArray(binds)) {
    const count = new Set([...blank.matchAll(/(?<![:\w]):(\d+)/g)].map((match) => match[1])).size
    return binds.slice(0, count).map((value) => structuredClone(value))
  }
  const names = new Set([...blank.matchAll(/(?<![:\w]):([A-Za-z_][\w$#]*)/g)].map((match) => match[1]!.toLowerCase()))
  return Object.fromEntries(Object.entries(binds).filter(([name]) => names.has(name.toLowerCase())).map(([name, value]) => [name, structuredClone(value)]))
}

/** 실행 기록(V$ 뷰)만 읽는 도구 — 사용자 SQL 을 실행하지 않는다 */
const CATALOG_TOOLS = new Set(['top_queries', 'captured_sql', 'impact_check'])

/** DB 오류 글에 덧붙일 안내 — 문법 · 이름 오류는 도구가 아니라 보낸 SQL 의 오타(식별자 중간의 공백 · 빠진 글자)인 경우가 흔하다.
 *  AI 가 "도구가 이 문법을 못 읽는다" 고 잘못 결론 내리지 않게 원인을 먼저 보라고 알려 준다. 해당 없으면 빈 글.
 *  실행 기록(GV$SQLAREA · GV$SQL_BIND_CAPTURE)을 읽는 도구는 SQL 을 받지 않으니, 이름 · 권한 오류는 오타가 아니라 계정에 SELECT_CATALOG_ROLE 이 없는 것이다 */
export function sqlErrorHint(message: string, tool?: string): string {
  if (tool && CATALOG_TOOLS.has(tool) && /ORA-00942|ORA-01031/i.test(message)) {
    return `Hint: ${tool} reads the database's execution records (V$ views), and the connected account is not allowed to read them (it lacks SELECT_CATALOG_ROLE). This is not a mistake in any SQL or name — do not retry or change anything. Continue the tuning with the tools that work (explain, table_info, compare), and tell the user that this account cannot read execution records, so this check was skipped.`
  }
  if (/ORA-00907|ORA-00933|ORA-00923|ORA-00936|ORA-00905/i.test(message)) {
    return 'Hint: this is a SQL syntax error. The tool passes the SQL to the database as written, so first compare the SQL you sent with your source character by character — a space inside an identifier (AD BK_ID instead of ADBK_ID), a missing comma or parenthesis, a typo in a keyword. Do not conclude that the tool cannot parse a construct; confirm column names with table_info and send the corrected SQL again.'
  }
  if (/NJS-138/i.test(message)) {
    return 'Hint: this database is older than Oracle 12.1 (for example 11g), which the default thin mode cannot reach. Tell the user to set SQL_TUNING_ORACLE_CLIENT to a 64-bit Oracle Instant Client 19c folder and use the 11g package of this server (it ships node_modules/oracledb with the native library). Do not retry until then.'
  }
  if (/DPI-1047/i.test(message)) {
    return 'Hint: SQL_TUNING_ORACLE_CLIENT is set, but no 64-bit Oracle Client library was found there. Tell the user to point it at an unzipped 64-bit Instant Client 19c folder (the one that contains oci.dll, libclntsh.so or libclntsh.dylib), or to remove it when the database is 12.1 or later. Do not retry until then.'
  }
  if (/ORA-01722/i.test(message)) {
    return 'Hint: ORA-01722 (invalid number) means a string was converted to a number and one value is not numeric. A rewrite that removes an implicit conversion (for example comparing a VARCHAR2 column with a number, or TO_NUMBER on a column) exposes such rows. Count them with query (for example SELECT COUNT(*) FROM t WHERE NOT REGEXP_LIKE(col, \'^-?[0-9.]+$\')) before choosing the comparison type; do not hide the error with a conversion that changes the result.'
  }
  if (/ORA-01861|ORA-01858|ORA-01843|ORA-01830/i.test(message)) {
    return "Hint: a date literal or bind does not match the date format. Write the conversion in the SQL with an explicit format (TO_DATE(:fromDt, 'YYYY-MM-DD')) and pass the value in that format — the same way in the original and the candidate. Do not rely on the session NLS_DATE_FORMAT."
  }
  if (/ORA-00904|ORA-00942|ORA-00911/i.test(message)) {
    return 'Hint: the database does not know that name. Check the spelling against table_info (and the schema: a table of another schema needs its prefix, or the connection setting "schema" must name it) before changing the query.'
  }
  return ''
}
