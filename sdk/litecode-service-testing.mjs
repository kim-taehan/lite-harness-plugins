// 생성물 — 직접 고치지 않는다. 원본: desktop 의 shared/plugins/serviceApi.ts · serviceHostCore.ts · composerButton.ts · compose.ts · serviceHostFake.ts · serviceDb.ts · dbClient.ts · docQuery.ts · docStore.ts · docMemory.ts · docCall.ts, 만드는 곳: scripts/generate-plugin-sdk.mjs
// 앱 없이 서비스 번들을 시험하는 가짜 host — 사용법은 docs/plugin-sdk/README.md. Node 도 cordis 도 쓰지 않는다.

// --- shared/plugins/channel.ts
// shared/plugins/ 의 조각 — 확장 ↔ 앱 통로 — 호출 · 알림 · 패널 이벤트. 쓰는 쪽은 이 조각 파일에서 바로 가져온다
// --- 확장 ↔ 앱 통로 (이슈 #536) ---
// 패널 → parent.postMessage({ litecode: 1, id, method, params }) → 화면의 확장 탭 → IPC extensions:call → 패널이 부를 수 있는 메서드(PANEL_CALL_METHODS)만 ctx.plugins 가 권한 검사 후 처리.
// 확장 id 는 메시지 내용이 아니라 어느 iframe 에서 왔나로 화면이 정한다. 앱 기능(파일 · 대화 · 네트워크 …)은 패널이 직접 부르지 않고 서비스의 host.call 로 부른다 (#1642)
/** 패널이 부를 수 있는 통로 메서드 (#1642) — 서비스 부르기와 UI 전용 표면뿐이다. 나머지 호출 표 메서드(storage · project · chat · network …)는 서비스의 host.call 만 부른다.
 *  이 밖의 이름은 호출 표에 있어도 패널에는 method-unknown */
const PANEL_CALL_METHODS = ['service.call', 'service.list', 'events.subscribe', 'panel.fullscreen', 'settings.open', 'panel.notify', 'panel.args', 'chat.current', 'panel.navigate'];
function isPanelCallMethod(value) {
    return typeof value === 'string' && PANEL_CALL_METHODS.some((method) => method === value);
}
/** 플러그인 알림의 종류 (#1337) */
const EXTENSION_NOTICE_LEVELS = ['info', 'success', 'warning', 'error'];
/** 앱 소식 → 필요한 권한 (null: 권한 없이) (#1336). 패널에는 보내지 않고(#1642), 서비스가 SERVICE_EVENTS 로 고른 것만 받는다 */
const PANEL_EVENT_PERMISSIONS = {
    /** 이 프로젝트의 대화에서 AI 턴이 끝났다 — { conversationId, outcome } */
    'chat.turnEnded': 'chat',
    /** 이 프로젝트 입력창의 보낼 수 있는 상태나 보는 대화가 바뀌었다 — ComposerState (0.2초 묶음, 글 내용은 없다, #2822) */
    'chat.composerChanged': 'chat',
    /** AI 가 이 프로젝트의 파일을 쓰거나 고쳤다 — { paths, truncated? } (0.5초 묶음) */
    'project.filesChanged': 'project',
    /** 사용량 장부가 늘었다 — {} (숫자는 usage.summary) */
    'usage.changed': 'usage',
};
function isPanelEventName(value) {
    return typeof value === 'string' && Object.hasOwn(PANEL_EVENT_PERMISSIONS, value);
}
const SERVICE_PANEL_EVENT_PREFIX = 'service.';
/** 서비스가 정하는 이름(접두어 뒤) — 글자로 시작하고 64자 안 */
const SERVICE_PANEL_EVENT_SUFFIX = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
function isServicePanelEventName(value) {
    return typeof value === 'string' && value.startsWith(SERVICE_PANEL_EVENT_PREFIX) && SERVICE_PANEL_EVENT_SUFFIX.test(value.slice(SERVICE_PANEL_EVENT_PREFIX.length));
}
function isAppPanelEvent(event) {
    return isPanelEventName(event.event);
}
/** chat.compose 의 target 'current' 를 화면이 못 한 까닭 (#2820) — 창이 { error } 로 답하고 서비스는 이 코드를 받는다 */
const COMPOSE_CURRENT_FAILURES = ['no-conversation', 'read-only', 'not-ready'];
function isComposeCurrentFailure(value) {
    return COMPOSE_CURRENT_FAILURES.some((failure) => failure === value);
}

// --- shared/plugins/limits.ts
// 확장 zip 검사의 상한 (이슈 #478) — 값은 여기 한 곳에만 둔다. 검사 함수는 시험용으로 다른 값을 받을 수 있다.
const MB = 1024 * 1024;
/** 근거: 확장은 JS·스킬 마크다운·작은 자산이라 보통 수 MB — 넉넉히 두되, 풀었을 때 디스크를 수 GB 채우는 zip bomb·수만 개 항목은 막는다.
 *  zipBytes · totalBytes · fileBytes 는 음성 입력을 플러그인으로 옮기며 올렸다(#2809, 사용자 결정 2026-12-02 — 옛 값 100MB · 200MB · 50MB):
 *  받아쓰기 모델 파일 하나가 228MB 이고 엔진까지 합치면 263MB 다. 플러그인은 서명된 저장소에서 받으므로 한도를 올려도 위험이 크게 늘지 않는다 */
const EXTENSION_LIMITS = {
    /** skills.writeFile 로 덧씌우는 .md 파일 하나 (2026-11-03) — 사내 표준 같은 문서. 모델이 읽는 글이라 크게 두지 않는다 */
    skillFileBytes: 512 * 1024,
    /** project.writeFile 로 쓰는 파일 하나 (#1714; 처음엔 .md 512KB, #1232). 근거: 스크린샷이 든 결과서 PDF · HTML 이 몇 MB 이고, 앱의 HTML 미리보기 한도(20MB)와 같다. base64 는 풀린 바이트로 센다 */
    projectWriteBytes: 20 * MB,
    /** zip 파일 자체 크기 — 이보다 크면 목록도 읽지 않는다. 배포 서버에서 받는 zip 도 이 상한을 넘지 못한다(pluginRepo/serverSource.ts) */
    zipBytes: 400 * MB,
    /** 항목 수 (폴더 항목 포함) — 목록을 읽기 전에 zip 끝 레코드의 수로 본다 */
    entries: 2000,
    /** 선언된 해제 크기의 합 */
    totalBytes: 600 * MB,
    /** 항목 하나의 선언된 해제 크기 — 모델 파일(228MB)이 들어가는 크기 */
    fileBytes: 300 * MB,
    /** extension.json — 메모리로 읽는 유일한 항목이라 따로 작게 */
    manifestBytes: 64 * 1024,
    /** manifest 의 name·description 글자 수 — 카드 제목·설명 한 줄 */
    nameLength: 80,
    descriptionLength: 300,
    /** manifest 의 details(선택, 이슈 #519) — 카드를 펼친 상세에 여러 줄로 보이는 긴 설명. 근거: 게임 규칙·조작법 같은 몇 문단이면 충분하고,
     *  목록(PluginSummary)에 실려 확장마다 IPC 로 오가므로 manifestBytes(64KB) 보다 훨씬 작게 둔다 */
    detailsLength: 2000,
    /** HTML 한 장을 읽어 화면에 보내는 크기 (이슈 #511, readEntry) — 진입 HTML 과 pages 의 장마다 같은 값이다. 근거: HTML 한 장(인라인 스크립트·스타일)은 보통 수백 KB 다 — 이 글은 IPC 로 한 번,
     *  iframe srcdoc 에 base64(약 1.33배)로 한 번 더 실리므로 파일 미리보기의 HTML 상한(1MB)의 두 배에서 멈춘다 */
    entryBytes: 2 * MB,
    /** manifest pages 의 화면 수 (#1778) — 진입 HTML 에 더해 옮겨 갈 수 있는 장 수. 근거: 한 플러그인의 패널이 설정·상세·목록 같은 화면 몇 개를 갖는 쓰임이고,
     *  화면을 옮길 때마다 HTML 과 자산을 새로 읽어 srcdoc 으로 다시 싣는다 — 장당 한도(entryBytes · panelAssets)가 장마다 따로 적용되므로 장 수가 곧 설치 폴더에서 읽을 수 있는 총량의 곱이다.
     *  8장이면 화면이 많은 도구도 담고, 한 플러그인이 설치 폴더 전체를 화면 목록으로 쓰지는 못한다. 값을 바꾸면 docs/plugin-sdk/README.md 의 '패널 화면 여러 장' 숫자도 같이(오류 문구는 이 값을 끼워 넣는다) */
    pages: 8,
    /** 진입 HTML(과 pages 의 장)이 상대 경로로 적은 같은 zip 의 스크립트 · 스타일시트 · 이미지 (#1339) — 수 · 하나 · 합. 근거: HTML 미리보기의 같은 폴더 자산과 같은 값
     *  (64개 · 하나 4MB · 합 32MB). 설치 검사의 fileBytes(300MB)보다 작게 둔 것은 이 글이 IPC 로 한 번, iframe srcdoc 에 base64 로 한 번 더 실리기 때문이다.
     *  넘는 자산은 패널 전체를 실패시키지 않고 빼기만 한다 */
    panelAssets: 64,
    panelAssetBytes: 4 * MB,
    panelAssetsBytes: 32 * MB,
    /** manifest fileActions (#1341) — 파일 우클릭 메뉴는 짧아야 한다(시안: 맞는 항목 3개까지 바로, 넘으면 하위 메뉴). 플러그인 하나가 메뉴를 채우지 않게
     *  항목 3개 · 메뉴 글 40자(언어 팩 이름 칸과 같은 폭) · 항목 하나의 파일 이름 패턴 10개 · 패턴 하나 64자 */
    fileActions: 3,
    fileActionLabelLength: 40,
    fileActionPatterns: 10,
    fileActionPatternLength: 64,
    // 언어 팩 (이슈 #525) — 번들(JSON)은 부팅·설치 검사·언어 전환 때 메모리로 읽고, 화면에 IPC 로 한 번 보낸다.
    // 근거(2026-10-20 실측): 내장 사전은 1309키, JSON 으로 ko 85KB·en 77KB, 가장 긴 값 745자(en). 한자는 UTF-8 3바이트라 같은 키 수의 중국어도 수백 KB 안이다
    /** 번들 맨 위 키 수 — 지금 키 수의 약 4배(키가 늘어날 여지). 넘으면 번들을 통째로 거절한다 */
    localeKeys: 5000,
    /** 값 하나의 글자 수 — 가장 긴 문구의 약 2.7배. 넘는 값은 버린다(그 키는 en 으로 보인다) */
    localeValueLength: 2000,
    /** 서비스 언어 팩의 label — 설정 > 일반 언어 드롭다운의 한 줄 */
    localeLabelLength: 40,
    // 확장 ↔ 앱 통로 (이슈 #536)
    /** storage 값 전체(확장 하나, JSON 글자 수). 근거: 서버 주소·고른 프로젝트 키·화면 상태 같은 설정이면 수 KB 다. 쓸 때마다 파일 전체를 다시 쓰고
     *  get 마다 IPC 로 오가므로 manifest 상한과 같은 크기에서 멈춘다 — 큰 자료(응답 캐시)는 담지 않는다 */
    storageBytes: 64 * 1024,
    /** secrets 파일 전체(봉한 값의 base64 포함). 근거: 토큰·비밀번호 몇 개 — 봉하면 base64 로 약 1.4배가 되어도 storage 와 같은 상한이면 넉넉하다 */
    secretsBytes: 64 * 1024,
    /** network.fetch 의 기한 — 요청부터 본문 끝까지. 근거: 사내 서버 API 는 보통 1초 안이고, 느린 검색 API 도 몇 초다. 패널이 오래 멈춰 보이지 않게 15초에서 끊는다 */
    fetchTimeoutMs: 15_000,
    /** network.fetch 응답 본문. 근거: JSON API 한 쪽(이슈 500개 페이지)이 수백 KB — 글로 IPC 두 번(메인→화면→iframe) 오가므로 5MB 에서 끊는다 */
    fetchBytes: 5 * MB,
    /** 같은 origin 리다이렉트를 따라가는 횟수 (브라우저는 20 — 로그인 리다이렉트 몇 번이면 충분하다) */
    fetchRedirects: 5,
    /** project.readFile. 근거: 설정 파일(sonar-project.properties 등)을 읽는 용도라 수 KB — 소스 파일 하나도 대부분 들어가는 256KB */
    projectFileBytes: 256 * 1024,
    /** project.exportFile 로 프로젝트 밖에 저장하는 원본 한 파일 (#1711). 근거: 결과서·가이드 PDF(이미지 포함 수 MB~수십 MB)가 목적이라 100MB(처음엔 zip 상한과 같았다) — 복사는 메모리에 올리지 않지만, 프로젝트 안 큰 산출물을 통째로 밖에 내보내는 길은 아니다 */
    exportFileBytes: 100 * MB,
    /** project.exportFile 저장 창 — 한 플러그인이 exportWindowMs 안에 띄울 수 있는 횟수 (넘으면 export-limit). 근거: 사용자가 직접 확인해야 쓰이지만 창이 연달아 뜨면 방해다 — 결과서 몇 개를 이어 저장해도 1분에 6번(10초에 한 번 꼴)이면 넉넉하고, 반복문 폭주는 막힌다 */
    exportsPerWindow: 6,
    exportWindowMs: 60_000,
    /** project.pickPath (이슈 #538, QA 03_qa_538) — 고르기 창은 앱 창에 모달로 붙는다. 확장이 취소된 창을 곧바로 다시 띄우면 사용자가 그 확장을 끄러 갈
     *  틈이 없다. 이 사이에 두 번 연달아 취소하면 pickBlockMs 동안 열지 않는다. 근거: 사람이 실수로 취소하고 다시 고르는 데는 몇 초면 되고,
     *  되풀이를 알아채고 설정 > 기능에서 끄기에는 30초면 넉넉하다 */
    /** chat.compose 의 글 길이 (이슈 #557) — 이슈 여러 개를 담은 요청 글이 넉넉히 들어가고, 입력창이 버거워지지 않는 정도 */
    composeChars: 20_000,
    /** project.listDir 한 번에 돌려줄 항목 수 (이슈 #548) — 패널의 폴더 트리 한 단계. 그 이상은 truncated 로 알린다 */
    listDirEntries: 1000,
    /** project.findFiles · countFiles 가 한 번에 훑는 항목 수 (2026-11-03) — 큰 저장소에서 멈추지 않게. 넘으면 truncated */
    walkEntries: 200_000,
    /** project.findFiles 결과 수 — 기본 · 최대 */
    findFilesDefault: 200,
    findFilesMax: 500,
    /** project.countFiles 가 세는 최대 파일 수 */
    countFilesMax: 100_000,
    pickCancelWindowMs: 10_000,
    pickBlockMs: 30_000,
    /** panel.notify · 도구 결과의 notify (#1337) — 알림 한 장의 제목 · 본문 글자 수. 근거: 토스트는 몇 초 머무는 한두 줄이라 manifest 의 name·description 과 같은 길이 */
    noticeTitleLength: 80,
    noticeBodyLength: 300,
    /** 플러그인 하나가 noticeWindowMs 안에 낼 수 있는 알림 수 — 넘으면 notify-limit. 근거: "분석 끝" 같은 소식은 몇 분에 한 번이고, 되풀이해 화면을 덮지 못하게 */
    noticesPerWindow: 5,
    noticeWindowMs: 60_000,
    /** host.composer.register (#2809) — 입력창 버튼의 아이콘(.svg) 파일 하나 · 툴팁 글자 수. 근거: 아이콘 SVG 는 보통 1~2KB 이고 화면에 data URL(base64)로 실리므로
     *  manifest 와 같은 64KB 에서 멈춘다. 툴팁은 한 줄이라 manifest 의 name 과 같은 길이 */
    composerIconBytes: 64 * 1024,
    composerTitleLength: 80,
    /** host.composer.update 의 live — 확정 글 · 임시 글 각각의 글자 수. 넘으면 끝만 남긴다. 근거: 화면에는 끝의 네 줄만 보이고, 2분 동안 말한 글이 약 1000자다 */
    composerLiveLength: 2000,
    /** panel.open — 한 플러그인이 이 시간 안에 패널을 열 수 있는 것은 한 번(넘으면 panel-open-limit). 근거: 답이 연달아 와도 사용자가 보던 탭이 계속 바뀌지 않게, 몇 초면 한 번 본 탭을 읽을 만하다 */
    panelOpenWindowMs: 10_000,
};

// --- shared/plugins/serviceApi.ts
// shared/plugins/ 의 조각 — 설치형 서비스의 호스트 API 허용 목록 (#1614, 설계 5·6장). 설치 검사 · 호스트 · 계약 테스트가 모두 이 파일 하나를 본다.
// 같은 프로세스에서 앱과 같은 권한으로 도는 코드라 이 목록은 실수를 막는 가드레일이지 보안 경계가 아니다(보안은 출처 확인 · 기본 꺼짐 · 동의 · 해시)
/** 이 앱이 아는 호스트 API 버전 — manifest `service.api` 는 1 이상 이 값 이하의 정수. 큰 값이면 설치를 거절한다(service-incompatible).
 *  2: host.db(문서 저장소, db.* 호출) 가 더해졌다 — 옛 앱(api 1)의 host 에는 db 가 없다 */
const SERVICE_API_LATEST = 2;
/** 서비스가 `inject` · `ctx.get` 으로 받을 수 있는 앱 서비스 키 (api 1) — 바탕 서비스 중 읽기용만.
 *  넣지 않는 것: 기능 묶음 서비스(꺼지면 사라진다 — 규칙 27 과 같은 이유) · settings · providers · engine · sso · account(키·토큰에 닿는다 — 규칙 15) · remote · extensions · 다른 플러그인의 ext_* */
const SERVICE_INJECT_ALLOWLIST = ['projects', 'usage'];
/** 서비스가 구독할 수 있는 소식 — 이름은 패널 소식(PANEL_EVENT_PERMISSIONS)과 한 벌이고, 필요한 권한도 그 표를 쓴다(Cordis 이벤트 이름은 서비스에 내주지 않는다).
 *  project: 앱 안의 출처에서 프로젝트를 알아내는 방법(소식에 directory 가 실린다) — 프로젝트를 모르면 호스트는 프로젝트별 서비스에 주지 않고 버린다 · 'app': 프로젝트 정보가 없어 scope: "app" 서비스만 받는다.
 *  source: 앱 안의 출처 이름(작성 안내 · .d.ts 의 이름 짝) · data: 서비스가 받는 값의 모양(TypeScript 글 — .d.ts 가 그대로 쓴다, 생성: scripts/generate-plugin-sdk.mjs).
 *  이 표에 적지 않은 소식은 허용하지 않는다. llm/tool-done 은 도구 인자·결과가 새므로 직접 주지 않고 project.filesChanged 로만 */
const SERVICE_EVENTS = {
    /** 앱의 chat/turn-ended — 대화가 있으면 그 작업 폴더(패널 소식과 같은 방식) */
    'chat.turnEnded': { project: 'conversation', source: 'chat/turn-ended', data: "{ directory?: string; conversationId: string; outcome: 'done' | 'interrupted' | 'failed' }" },
    /** 쓰기·고치기 도구의 끝과 폴더 감시(#2061 — 셸 · 편집기 · git · 다른 플러그인)를 0.5초 묶음으로 — 등록 경로(projectsAt) */
    'project.filesChanged': {
        project: 'registered-path',
        source: 'llm/tool-done (쓰기·고치기) + 폴더 감시',
        data: '{ directory?: string; /** 프로젝트 기준 상대 경로(정렬, 최대 200개) — 지워진 파일 · 폴더일 수도 있다(읽기 전에 ENOENT 를 처리한다) */ paths: string[]; /** 상한을 넘었거나 OS 가 바뀜을 놓쳤다 — 필요하면 다시 읽는다 */ truncated?: boolean }',
    },
    /** 입력창의 보낼 수 있는 상태 · 보는 대화가 바뀜 (#2822) — 화면이 그 대화의 프로젝트 폴더로 알리고 메인이 폴더마다 0.2초에 한 번까지 묶는다. 글 내용은 싣지 않는다(있다·없다만) */
    'chat.composerChanged': {
        project: 'conversation',
        source: '입력창(화면)',
        data: "{ directory?: string; /** 그 프로젝트에서 지금 보는 대화 — 없으면(다른 프로젝트로 옮김 · 대화를 닫음 · 앱 창이 닫히거나 새로 고침) null */ conversationId: string | null; /** 입력창에 글이 있다 — 글 내용은 주지 않는다. 인용(quote)은 세지 않는다 */ hasText: boolean; /** 첨부가 있다 — 인용(quote)은 세지 않는다 */ hasAttachments: boolean; /** 도는 턴 · 대기열이 있다 */ busy: boolean; /** 보낼 수 없는 까닭(attention · no-model · read-only 순으로 하나) — 보낼 수 있으면 없다 */ blocked?: 'no-model' | 'read-only' | 'attention' }",
    },
    /** 앱의 usage/changed — 인자가 없어 프로젝트를 모른다 */
    'usage.changed': { project: 'app', source: 'usage/changed', data: '{}' },
};
function isServiceEventName(value) {
    return typeof value === 'string' && Object.hasOwn(SERVICE_EVENTS, value);
}
/** 그 소식을 받으려면 플러그인이 가져야 하는 권한 — 패널과 같은 표 */
function serviceEventPermission(event) {
    return PANEL_EVENT_PERMISSIONS[event];
}
/** 프로젝트를 모르는 소식인가 — scope: "app" 서비스만 받을 수 있다 */
function isAppOnlyServiceEvent(event) {
    return SERVICE_EVENTS[event].project === 'app';
}
/** 서비스가 host.call 로 부를 수 있는 통로 메서드 — 앱의 호출 표(CALL_TABLE)와 같은 이름이고, 권한 검사도 그 표가 한다(manifest permissions).
 *  chat.composerState → ComposerState(composerState.ts — 그 프로젝트 입력창의 보낼 수 있는 상태, 글 내용 없이) 는 chat 권한, 화면이 답한다(#2822). 서비스 전용 — 패널은 부르지 못한다.
 *  llm.ask { prompt } → { text } 는 앱의 기본 모델에 한 번 묻는다(llm 권한 필요, 위 LLM_ASK_* 제한 — 횟수·동시 수 넘으면 llm-limit).
 *  project.exportFile { path, name? } → { saved, name? } 는 프로젝트 안 파일 하나를 사용자가 저장 창에서 고른 곳에 복사한다(project 권한, 고른 경로는 돌려주지 않는다). 서비스 전용 — 패널은 부르지 못한다.
 *  sso.token { fresh? } → { token, expiresIn } 은 SSO 로그인 계정의 IdP 토큰(identity 권한, #2941 — 사용자 결정 2026-12-31). 서비스 전용 — 패널은 부르지 못한다. 받아 둔 것을 다시 주고, fresh: true 면 새로 받는다(업무 서버가 401 일 때).
 *  실패는 sso-not-logged-in · sso-not-sso-login(SSO 가 아닌 방식으로 로그인돼 있다 — SSO 로 다시 로그인, #2943) · sso-reauth-required(앱이 다시 연결 알림을 띄운다) · sso-unavailable.
 *  sso.reauth → true 는 앱 알림의 [다시 연결]과 같이 브라우저로 SSO 다시 연결 화면을 연다(identity 권한 — 사용자가 그 플러그인을 누른 직후에만(입력창 버튼 action 중 · 패널에서 누른 service.call 뒤 30초), 아니면 not-allowed · 계정이 없으면 sso-not-logged-in),
 *  sso.status → { loggedIn, reauthNeeded } 로 끝났는지 다시 묻는다(#2830). 로그인 키는 어느 결과에도 싣지 않는다.
 *  db.get · set · delete · list · query · batch · usage 는 플러그인 하나의 문서 저장소(host.db, 권한 없이 — storage 와 같은 급, 아래 SERVICE_DB_LIMITS 한도). 서비스 전용이라 패널은 부르지 못한다(PANEL_CALL_METHODS 에 없다).
 *  빠진 것: secrets.get(서비스는 비밀을 읽지 않는다 — 비밀은 ${secret:}→mcp.env 로만 자식 프로세스에 전달된다, 쓰기·지우기 secrets.set · secrets.delete 는 된다), 그리고 서비스에 뜻이 없는 panel.args(파일 메뉴로 그 탭에 넘어온 값을 패널이 읽는 것) · panel.navigate(패널이 화면을 옮기는 것, #1778) · events.subscribe(서비스는 ctx.on) · service.call · service.list(자기 자신).
 *  화면이 해야 끝나는 것(SERVICE_UI_METHODS — panel.fullscreen · panel.open · settings.open 포함)도 허용한다 — 메인이 그 프로젝트 폴더의 창에 화면 동작을 보내고 답을 받는다. 보이는 그 플러그인 탭이 없으면 no-window. project.pickPath 는 부모 없는 고르기 창을 띄운다.
 *  호출 표에 메서드가 늘면 여기에 넣을지 빼놓을지 정해야 한다 — tests/unit/arch/pluginServiceApi.test.ts */
const SERVICE_CALL_METHODS = [
    'storage.get',
    'storage.set',
    'storage.delete',
    'secrets.set',
    'secrets.delete',
    'network.fetch',
    'network.connection',
    'network.setConnection',
    'sso.token',
    'sso.reauth',
    'sso.status',
    'project.info',
    'project.readFile',
    'project.openFile',
    'project.openTabs',
    'project.pickPath',
    'project.changedFiles',
    'project.listDir',
    'project.findFiles',
    'project.countFiles',
    'project.fileInfo',
    'project.writeFile',
    'project.removeFile',
    'project.exportFile',
    'settings.summary',
    'settings.check',
    'chat.compose',
    'chat.open',
    'chat.current',
    'chat.composerState',
    'chat.exists',
    'chat.titles',
    'mcp.call',
    'mcp.status',
    'usage.summary',
    'panel.notify',
    'panel.fullscreen',
    'panel.open',
    'settings.open',
    'llm.ask',
    'db.get',
    'db.set',
    'db.delete',
    'db.list',
    'db.query',
    'db.batch',
    'db.usage',
];
/** 호출이 통과하면 그 프로젝트의 창이 해야 끝나는 것 — 메인이 화면 동작(PluginUiAction)을 보내고 창의 답을 기다린다. 답이 없으면(창이 없다) no-window.
 *  new 대화 · 대화 열기 · 파일 열기는 null, chat.current · chat.composerState · project.openTabs 는 화면이 준 값을 돌려준다 */
const SERVICE_UI_METHODS = ['chat.compose', 'chat.open', 'project.openFile', 'chat.current', 'chat.composerState', 'project.openTabs', 'panel.fullscreen', 'panel.open', 'settings.open'];
function isServiceCallMethod(value) {
    return typeof value === 'string' && SERVICE_CALL_METHODS.some((method) => method === value);
}
/** sso.token 의 인자 { fresh?: boolean } (#2941) — 진짜 호출 표와 가짜 host 가 같이 쓴다. 모양이 틀리면 undefined(params-invalid) */
function ssoTokenFresh(params) {
    if (params === undefined || params === null)
        return false;
    // guards.ts 의 isRecord 와 같은 판정 — 이 파일은 SDK 가짜 host 묶음에 들어가 다른 shared 파일을 import 하지 못한다
    if (typeof params !== 'object' || Array.isArray(params))
        return undefined;
    const fresh = 'fresh' in params && params.fresh !== undefined ? params.fresh : false;
    return typeof fresh === 'boolean' ? fresh : undefined;
}
/** sso.reauth (#2830) — 패널에서 사용자가 누른 service.call 뒤 이만큼 다시 연결을 허용한다. 근거: 누른 뒤 서비스가 상태를 묻고 브라우저를 여는 데 넉넉한 시간(입력창 마이크 마무리 몫과 같은 30초) */
const SSO_REAUTH_PRESS_MS = 30_000;
/** 근거: 진행 상황 · 상태 요약 같은 작은 값이 목적이다. 큰 자료는 service.call 로 당겨 가게 */
const PANEL_PUSH_MAX_BYTES = 64 * 1024;
/** 근거: 화면 갱신이 1초에 몇 번이면 충분하다 — 넘으면 말없이 버린다(마지막 값이 필요하면 서비스가 모아 보낸다) */
const PANEL_PUSH_MAX_PER_SECOND = 20;
// llm.ask (#1678) — 앱의 기본 모델에 한 번 묻고 답 글을 받는다. 남용 제한의 숫자
/** 근거: 한두 쪽 글을 요약·분류하기에 넉넉한 양(수천 토큰)이고, 큰 자료는 플러그인이 쪼개 묻게 한다 */
const LLM_ASK_MAX_PROMPT_BYTES = 32 * 1024;
/** 근거: 한 번 묻고 받는 답은 요약·분류·짧은 글 수준이다 — 질문 상한과 같게 두면 한 번에 나오는 글이 화면·저장에 부담이 되지 않는다 */
const LLM_ASK_MAX_ANSWER_BYTES = 32 * 1024;
/** 근거: 대화 제목(15초)보다 긴 답을 받지만, 한 번 묻기가 대화 턴처럼 오래 붙잡지 않게 1분에서 멈춘다 */
const LLM_ASK_TIMEOUT_MS = 60_000;
/** 근거: 사용자가 쓰는 대화와 같은 모델·게이트웨이를 나눠 쓰므로, 플러그인 하나가 1분에 열 번(6초에 한 번 꼴)이면 일반 쓰임에는 충분하고 반복문 폭주는 막힌다 */
const LLM_ASK_MAX_PER_WINDOW = 10;
const LLM_ASK_WINDOW_MS = 60_000;
/** 근거: 한 번이 최대 1분 가므로 횟수 제한만으로는 임시 세션이 열 개까지 겹친다 — 둘이면 "하나 돌리며 다음 준비"에 충분하고, 사용자 대화 턴이 엔진·게이트웨이에서 밀리지 않는다 */
const LLM_ASK_MAX_CONCURRENT = 2;
// host.db (db.* 호출) — 서비스 하나의 문서 저장소. 새 권한 없이 storage 와 같은 급이라 자기 이름 공간만 만지고, 대신 아래 한도가 남용을 막는다. 써 보며 조정한다(베타)
/** 근거: 256KB — plugins 가 알려 준 지금 meta.json 파일 한도와 같다. 결과서 HTML 같은 산출물은 넣지 않는 원칙(목록·조회용 작은 기록) */
const DOC_BYTES = 256 * 1024;
/** 근거: 200MB — storage 64KB 의 3,000배. 문서 10만 개(각 ~1KB, 약 100MB)가 한 컬렉션에 들어가고도 남는다. 플러그인 하나가 모든 프로젝트에서 쓰는 문서 바이트 합 */
const TOTAL_BYTES = 200 * 1024 * 1024;
const SERVICE_DB_LIMITS = {
    /** 문서 하나(JSON 글자의 UTF-8 바이트) */
    docBytes: DOC_BYTES,
    /** 플러그인·프로젝트당 컬렉션 수 — 근거: 이력·요약·상태 같은 종류 몇 개면 충분하다 */
    collections: 20,
    /** 컬렉션당 문서 수 — 근거(동봉 Electron 실측, 문서 ~1KB·정렬 필드 색인 없음 — 정렬·조건 query 는 컬렉션을 훑는다):
     *  1만 개 조건+정렬 query 7ms · 5만 개 34ms(다음 쪽 58ms) · 10만 개 66ms(다음 쪽 135ms). 문서가 ~2KB 면 5만 개 105ms(다음 쪽 200ms), 10만 개 213ms(다음 쪽 440ms)라
     *  ~2KB 문서까지 쪽당 약 200ms 안에 드는 5만 개로 둔다. id 순 list 와 정렬 없는 query 는 기본키 색인을 타서 10만 개에서도 1ms 안쪽이다 */
    docsPerCollection: 50_000,
    /** 플러그인 하나가 모든 프로젝트에서 쓰는 문서 바이트 합 */
    totalBytes: TOTAL_BYTES,
    /** list·query 한 번에 돌려주는 문서 수 — 근거: 패널 한 화면. 더 보려면 cursor(마지막으로 본 정렬 값 · id 에서 이어 읽는다) */
    pageDefault: 50,
    pageMax: 200,
    /** batch 한 번의 연산 수 — 근거: 한 트랜잭션을 짧게 */
    batchOps: 50,
    /** query 한 번의 조건 수 — 근거: 색인 없는 훑기라 조건이 많아야 소용없다 */
    conditions: 10,
    /** where 의 `in` 값 수 */
    inValues: 100,
};

// --- shared/plugins/docQuery.ts
// host.db 의 이름 · 조건 검사와 조건 계산 (참조 평가기) — Node 도 SQLite 도 모른다.
// 가짜 host(메모리)가 이 함수로 조건을 계산하고, 진짜 저장소(src/services/plugins/docStore)는 같은 조건을 SQL 로 번역한다. 둘이 어긋나지 않게
// 같은 사례 표를 양쪽에 돌려 확인한다(tests/unit/services/plugins/docStore/sqliteDocStore.test.ts). 그래서 여기의 규칙이 "정답"이다:
//  · 필드가 없거나 null · 객체 · 배열이면 어떤 조건에도 맞지 않는다(`!=` 도). 값의 종류(글 · 숫자 · 참거짓)가 조건 값과 다르면 맞지 않는다.
//  · 글은 코드 포인트 순(SQLite 의 BINARY 비교와 같다)으로, 숫자는 크기로 비교한다. 참거짓은 `=` `!=` `in` 만 쓴다.
//  · 정렬: 값이 없는 문서(없음 · null · 객체 · 배열) → 숫자·참거짓(거짓 < 참) → 글 순이고, 같으면 id 순. 내림차순은 통째로 뒤집는다.
/** 근거: 컬렉션 이름은 사람이 읽는 몇 마디(runs · tuning.history) — 64자면 넉넉하다 */
const DOC_COLLECTION_MAX_LENGTH = 64;
/** 근거: id 는 UUID · 시각 · 해시 같은 키 — 128자면 넉넉하다 */
const DOC_ID_MAX_LENGTH = 128;
/** 근거: 점 경로 깊이 5 — `meta.size` 같은 한두 단이 보통이다 */
const FIELD_MAX_DEPTH = 5;
const NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;
// 마디는 글자나 _ 로 시작한다 — 숫자만 있는 마디(`a.0`)는 SQLite JSON 경로에서 배열 순번과 헷갈린다
const FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
/** 근거: cursor 는 마지막 문서의 정렬 값(글이면 글 그대로)과 id 를 담는다 — 정렬 값이 긴 글이면 커진다. 4096자면 정렬 필드로 쓰는 글(이름 · 시각 · 상태)에 넘치고, 넘는 문서는 이어 보기를 못 하므로 params-invalid 로 알린다 */
const DOC_CURSOR_MAX_LENGTH = 4096;
const DOC_OPS = ['=', '!=', '<', '<=', '>', '>=', 'in', 'prefix'];
const isDocCollection = (value) => typeof value === 'string' && value.length <= DOC_COLLECTION_MAX_LENGTH && NAME_PATTERN.test(value);
const isDocId = (value) => typeof value === 'string' && value.length <= DOC_ID_MAX_LENGTH && NAME_PATTERN.test(value);
const isDocField = (value) => typeof value === 'string' && FIELD_PATTERN.test(value) && value.split('.').length <= FIELD_MAX_DEPTH;
function isJsonObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** 값의 종류 — 조건에 쓰는 것(글 · 숫자 · 참거짓)만. 나머지(없음 · null · 객체 · 배열 · 무한대)는 undefined */
function scalarKind(value) {
    if (typeof value === 'string')
        return 'string';
    if (typeof value === 'boolean')
        return 'boolean';
    return typeof value === 'number' && Number.isFinite(value) ? 'number' : undefined;
}
const isScalar = (value) => scalarKind(value) !== undefined;
/** 문서를 JSON 글로 — JSON 으로 못 바꾸는 값(순환 · BigInt · 함수만 있는 값)이면 undefined. 객체여야 한다 */
function docJson(doc) {
    if (!isJsonObject(doc))
        return undefined;
    try {
        return JSON.stringify(doc);
    }
    catch {
        return undefined;
    }
}
/** 점 경로를 따라 읽는다 — 자기 속성만(상속된 constructor 같은 것은 없는 것) */
function readField(doc, field) {
    let current = doc;
    for (const part of field.split('.')) {
        if (!isJsonObject(current) || !Object.hasOwn(current, part))
            return undefined;
        current = current[part];
    }
    return current;
}
/** 코드 포인트 순 비교 — UTF-16 순서(`<`)는 이모지와 U+E000 이상 글자에서 UTF-8 순서와 갈린다 */
function compareText(a, b) {
    const left = Array.from(a, (char) => char.codePointAt(0) ?? 0);
    const right = Array.from(b, (char) => char.codePointAt(0) ?? 0);
    for (let at = 0; at < left.length && at < right.length; at++) {
        const diff = (left[at] ?? 0) - (right[at] ?? 0);
        if (diff !== 0)
            return diff;
    }
    return left.length - right.length;
}
function compareScalar(a, b) {
    if (typeof a === 'string' && typeof b === 'string')
        return compareText(a, b);
    return Number(a) - Number(b);
}
function conditionHolds(doc, condition) {
    const actual = readField(doc, condition.field);
    const kind = scalarKind(actual);
    if (kind === undefined || !isScalar(actual))
        return false;
    const { op, value } = condition;
    if (op === 'in')
        return Array.isArray(value) && value.some((item) => scalarKind(item) === kind && compareScalar(actual, item) === 0);
    if (Array.isArray(value) || scalarKind(value) !== kind)
        return false;
    if (op === 'prefix')
        return typeof actual === 'string' && typeof value === 'string' && actual.startsWith(value);
    const diff = compareScalar(actual, value);
    if (op === '=')
        return diff === 0;
    if (op === '!=')
        return diff !== 0;
    if (op === '<')
        return diff < 0;
    if (op === '<=')
        return diff <= 0;
    if (op === '>')
        return diff > 0;
    return diff >= 0;
}
/** 조건이 모두 맞나 (AND) */
function docMatches(doc, where) {
    return where.every((condition) => conditionHolds(doc, condition));
}
/** 정렬 값 — rank 0: 값 없음, 1: 숫자 · 참거짓(거짓 0 · 참 1), 2: 글 */
function sortKey(doc, field) {
    const actual = readField(doc, field);
    const kind = scalarKind(actual);
    if (kind === 'string' && typeof actual === 'string')
        return { rank: 2, value: actual };
    if (kind === 'number' && typeof actual === 'number')
        return { rank: 1, value: actual };
    if (kind === 'boolean')
        return { rank: 1, value: actual === true ? 1 : 0 };
    return { rank: 0, value: 0 };
}
/** 문서의 정렬 위치 — 이어 보기 cursor 에 담는다. 정렬이 없으면 id 만 */
function docPosition(entry, field) {
    const key = field === undefined ? { rank: 0, value: 0 } : sortKey(entry.doc, field);
    return { ...key, id: entry.id };
}
function comparePosition(a, b) {
    return a.rank - b.rank || (a.rank === 0 ? 0 : compareScalar(a.value, b.value)) || compareText(a.id, b.id);
}
/** 위치 → cursor 글 (JSON 을 URL 글자로) — 너무 길면 undefined */
function encodeDocCursor(position) {
    const text = encodeURIComponent(JSON.stringify([position.rank, position.value, position.id]));
    return text.length <= DOC_CURSOR_MAX_LENGTH ? text : undefined;
}
function decodeDocCursor(cursor) {
    if (cursor.length > DOC_CURSOR_MAX_LENGTH)
        return undefined;
    try {
        const raw = JSON.parse(decodeURIComponent(cursor));
        if (!Array.isArray(raw) || raw.length !== 3)
            return undefined;
        const [rank, value, id] = raw;
        if (!isDocId(id))
            return undefined;
        if (rank === 0 && value === 0)
            return { rank, value, id };
        if (rank === 1 && typeof value === 'number' && Number.isFinite(value))
            return { rank, value, id };
        if (rank === 2 && typeof value === 'string')
            return { rank, value, id };
        return undefined;
    }
    catch {
        return undefined;
    }
}
/** 조건 · 정렬 · 쪽 나누기 — 참조 평가기. 정렬이 없으면 id 순. more: limit 뒤에 문서가 더 있다 */
function queryDocEntries(entries, query) {
    const field = query.orderBy?.field;
    const sign = query.orderBy?.dir === 'desc' ? -1 : 1;
    const keyed = entries.filter((entry) => docMatches(entry.doc, query.where)).map((entry) => ({ entry, position: docPosition(entry, field) }));
    keyed.sort((a, b) => sign * comparePosition(a.position, b.position));
    const { after } = query;
    const rest = after ? keyed.filter((item) => sign * comparePosition(item.position, after) > 0) : keyed;
    const page = rest.slice(0, query.limit + 1);
    return { docs: page.slice(0, query.limit).map((item) => item.entry), more: page.length > query.limit };
}
const bad = { ok: false };
function parseCondition(raw, limits) {
    if (!isJsonObject(raw) || !isDocField(raw.field))
        return bad;
    const op = DOC_OPS.find((candidate) => candidate === raw.op);
    if (op === undefined)
        return bad;
    const field = raw.field;
    const value = raw.value;
    if (op === 'in') {
        if (!Array.isArray(value) || value.length === 0 || value.length > limits.inValues)
            return bad;
        const first = scalarKind(value[0]);
        const items = value.filter(isScalar);
        // 한 종류만 — 섞으면 SQL 쪽 비교 규칙(종류가 다르면 절대 같지 않음)과 설명이 길어진다
        return first !== undefined && items.length === value.length && items.every((item) => scalarKind(item) === first) ? { ok: true, value: { field, op, value: items } } : bad;
    }
    if (!isScalar(value))
        return bad;
    if (op === 'prefix' && typeof value !== 'string')
        return bad;
    if (typeof value === 'boolean' && op !== '=' && op !== '!=')
        return bad;
    return { ok: true, value: { field, op, value } };
}
function parseOrderBy(raw) {
    if (raw === undefined)
        return { ok: true, value: undefined };
    if (!isJsonObject(raw) || !isDocField(raw.field))
        return bad;
    if (raw.dir !== undefined && raw.dir !== 'asc' && raw.dir !== 'desc')
        return bad;
    return { ok: true, value: { field: raw.field, dir: raw.dir ?? 'asc' } };
}
/** list · query 의 인자 — where · orderBy 는 filters 일 때만(list 는 조건이 없다). 모양이 틀리면 ok: false */
function parseDocQuery(params, limits, filters) {
    const { limit = limits.pageDefault, cursor, where = [], orderBy } = params;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > limits.pageMax)
        return bad;
    const after = cursor === undefined ? undefined : typeof cursor === 'string' ? decodeDocCursor(cursor) : undefined;
    if (cursor !== undefined && !after)
        return bad;
    if (!filters)
        return { ok: true, value: { where: [], limit, ...(after && { after }) } };
    if (!Array.isArray(where) || where.length > limits.conditions)
        return bad;
    const conditions = [];
    for (const raw of where) {
        const parsed = parseCondition(raw, limits);
        if (!parsed.ok)
            return bad;
        conditions.push(parsed.value);
    }
    const order = parseOrderBy(orderBy);
    if (!order.ok)
        return bad;
    return { ok: true, value: { where: conditions, ...(order.value && { orderBy: order.value }), limit, ...(after && { after }) } };
}

// --- shared/plugins/docStore.ts
/** set 이 한도에 걸리는가 — 컬렉션은 문서가 있을 때만 있으므로 빈 컬렉션에 처음 쓰면 컬렉션이 늘어난다. 총 용량은 늘어나는 쓰기만 막는다(줄이는 쓰기는 가득 차도 된다) */
function setFailure(limits, facts, newBytes) {
    if (newBytes > limits.docBytes)
        return 'doc-too-big';
    const grows = newBytes - (facts.oldBytes ?? 0);
    if (facts.oldBytes === undefined) {
        if (facts.collectionDocs === 0 && facts.scopeCollections >= limits.collections)
            return 'collection-limit';
        if (facts.collectionDocs >= limits.docsPerCollection)
            return 'collection-full';
    }
    if (grows > 0 && facts.totalBytes + grows > limits.totalBytes)
        return 'db-full';
    return undefined;
}
const utf8Bytes = (text) => new TextEncoder().encode(text).length;

// --- shared/plugins/docMemory.ts
const keyOf = (scope, collection, id) => JSON.stringify([scope, collection, id]);
class MemoryDocStore {
    limits;
    rows = new Map();
    constructor(limits = SERVICE_DB_LIMITS) {
        this.limits = limits;
    }
    get(scope, collection, id) {
        const row = this.rows.get(keyOf(scope, collection, id));
        return row ? parse(row.json) : null;
    }
    query(scope, collection, query) {
        const entries = [];
        for (const row of this.rows.values())
            if (row.scope === scope && row.collection === collection)
                entries.push({ id: row.id, doc: parse(row.json) });
        return queryDocEntries(entries, query);
    }
    apply(scope, ops) {
        const before = new Map(this.rows);
        for (const op of ops) {
            const failure = this.applyOne(scope, op);
            if (failure) {
                this.rows.clear();
                for (const [key, row] of before)
                    this.rows.set(key, row);
                return { ok: false, error: failure };
            }
        }
        return { ok: true };
    }
    usage(scope) {
        let bytes = 0;
        let docs = 0;
        const collections = new Set();
        for (const row of this.rows.values()) {
            bytes += row.bytes;
            if (row.scope === scope) {
                docs++;
                collections.add(row.collection);
            }
        }
        return { bytes, docs, collections: collections.size };
    }
    applyOne(scope, op) {
        const key = keyOf(scope, op.collection, op.id);
        if (op.op === 'delete') {
            this.rows.delete(key);
            return undefined;
        }
        const bytes = utf8Bytes(op.json);
        const usage = this.usage(scope);
        let collectionDocs = 0;
        for (const row of this.rows.values())
            if (row.scope === scope && row.collection === op.collection)
                collectionDocs++;
        const failure = setFailure(this.limits, { oldBytes: this.rows.get(key)?.bytes, collectionDocs, scopeCollections: usage.collections, totalBytes: usage.bytes }, bytes);
        if (failure === undefined)
            this.rows.set(key, { scope, collection: op.collection, id: op.id, json: op.json, bytes });
        return failure;
    }
}
function parse(json) {
    const value = JSON.parse(json);
    return isJsonObject(value) ? value : {};
}

// --- shared/plugins/docCall.ts
// db.* 호출의 인자 검사와 실행 — 진짜 앱의 처리기(src/services/plugins/calls/db.ts)와 가짜 host 가 같이 쓴다. 그래서 인자 규칙 · 결과 모양 · 오류 코드가 갈라지지 않는다.
// 이름 공간(scope)과 켜짐(not-on · no-project)은 부르는 쪽이 정한다 — 여기는 저장소와 scope 를 받아 처리만 한다
const DB_CALL_METHODS = ['db.get', 'db.set', 'db.delete', 'db.list', 'db.query', 'db.batch', 'db.usage'];
const isDbCallMethod = (method) => DB_CALL_METHODS.some((name) => name === method);
function opOf(raw) {
    if (!isJsonObject(raw) || !isDocCollection(raw.collection) || !isDocId(raw.id))
        return undefined;
    if (raw.op === 'delete')
        return { op: 'delete', collection: raw.collection, id: raw.id };
    if (raw.op !== 'set')
        return undefined;
    const json = docJson(raw.doc);
    return json === undefined ? undefined : { op: 'set', collection: raw.collection, id: raw.id, json };
}
/** 인자를 검사해 처리할 일로 — 모양이 틀리면 undefined(params-invalid) */
function parseDbCall(method, params, limits) {
    if (method === 'db.usage')
        return { kind: 'usage' };
    if (!isJsonObject(params))
        return undefined;
    if (method === 'db.batch') {
        const { ops } = params;
        if (!Array.isArray(ops) || ops.length === 0 || ops.length > limits.batchOps)
            return undefined;
        const parsed = ops.map(opOf);
        return parsed.every((op) => op !== undefined) ? { kind: 'write', ops: parsed.filter((op) => op !== undefined) } : undefined;
    }
    if (!isDocCollection(params.collection))
        return undefined;
    const collection = params.collection;
    if (method === 'db.list' || method === 'db.query') {
        const query = parseDocQuery(params, limits, method === 'db.query');
        return query.ok ? { kind: 'query', collection, query: query.value } : undefined;
    }
    if (!isDocId(params.id))
        return undefined;
    const id = params.id;
    if (method === 'db.get')
        return { kind: 'get', collection, id };
    const op = opOf({ ...params, op: method === 'db.set' ? 'set' : 'delete' });
    return op ? { kind: 'write', ops: [op] } : undefined;
}
function runDbCall(store, scope, call, limits) {
    if (call.kind === 'get')
        return { ok: true, result: store.get(scope, call.collection, call.id) };
    if (call.kind === 'usage')
        return { ok: true, result: { ...store.usage(scope), limits: { ...limits } } };
    if (call.kind === 'write') {
        const written = store.apply(scope, call.ops);
        return written.ok ? { ok: true, result: null } : written;
    }
    const page = store.query(scope, call.collection, call.query);
    const last = page.docs.at(-1);
    if (!page.more || !last)
        return { ok: true, result: { docs: page.docs } };
    // 마지막으로 본 문서의 정렬 값 · id 가 다음 쪽의 출발점이다 — 정렬 값이 너무 긴 글이라 cursor 가 안 만들어지면 이어 볼 수 없으니 조용히 자르지 않고 알린다
    const cursor = encodeDocCursor(docPosition(last, call.query.orderBy?.field));
    return cursor === undefined ? { ok: false, error: 'params-invalid' } : { ok: true, result: { docs: page.docs, cursor } };
}

// --- shared/plugins/serviceDb.ts
function dbPage(result) {
    if (!isJsonObject(result) || !Array.isArray(result.docs))
        throw new Error('unexpected db reply');
    const docs = result.docs.flatMap((item) => (isJsonObject(item) && typeof item.id === 'string' && isJsonObject(item.doc) ? [{ id: item.id, doc: item.doc }] : []));
    return typeof result.cursor === 'string' ? { docs, cursor: result.cursor } : { docs };
}
function dbUsage(result) {
    if (!isJsonObject(result) || typeof result.bytes !== 'number' || typeof result.docs !== 'number' || typeof result.collections !== 'number' || !isJsonObject(result.limits))
        throw new Error('unexpected db reply');
    const { limits } = result;
    const field = (name) => {
        const value = limits[name];
        if (typeof value !== 'number')
            throw new Error('unexpected db reply');
        return value;
    };
    return {
        bytes: result.bytes,
        docs: result.docs,
        collections: result.collections,
        limits: { docBytes: field('docBytes'), collections: field('collections'), docsPerCollection: field('docsPerCollection'), totalBytes: field('totalBytes'), pageDefault: field('pageDefault'), pageMax: field('pageMax'), batchOps: field('batchOps'), conditions: field('conditions'), inValues: field('inValues') },
    };
}
/** host.db — host.call('db.*') 를 서비스가 쓰기 좋게 감싼 것뿐이다. 진짜 호스트와 가짜 host 가 같이 쓴다 */
function serviceDb(call) {
    return {
        async get(collection, id, options) {
            const result = await call('db.get', { collection, id }, options?.directory);
            if (result === null)
                return null;
            if (!isJsonObject(result))
                throw new Error('unexpected db reply');
            return result;
        },
        async set(collection, id, doc, options) {
            await call('db.set', { collection, id, doc }, options?.directory);
        },
        async delete(collection, id, options) {
            await call('db.delete', { collection, id }, options?.directory);
        },
        async list(collection, params = {}, options) {
            return dbPage(await call('db.list', { collection, ...params }, options?.directory));
        },
        async query(collection, params, options) {
            return dbPage(await call('db.query', { collection, ...params }, options?.directory));
        },
        async batch(ops, options) {
            await call('db.batch', { ops }, options?.directory);
        },
        async usage(options) {
            return dbUsage(await call('db.usage', {}, options?.directory));
        },
    };
}

// --- shared/plugins/serviceHostCore.ts
/** 이 서비스가 받기로 한 소식의 받는 곳 — 호스트가 deliver 로 넣는다. 핸들러가 던져도(비동기 포함) 서비스 밖으로 새지 않는다 */
class ServiceEvents {
    handlers = new Map();
    /** 소식 하나를 받는다 — 돌려준 함수로 그만 받는다 */
    on(name, handler) {
        const set = this.handlers.get(name) ?? new Set();
        set.add(handler);
        this.handlers.set(name, set);
        return () => void set.delete(handler);
    }
    deliver(name, data) {
        for (const handler of [...(this.handlers.get(name) ?? [])]) {
            try {
                Promise.resolve(handler(data)).catch((error) => console.error(`[pluginServices] ${name} 처리 실패`, error));
            }
            catch (error) {
                console.error(`[pluginServices] ${name} 처리 실패`, error);
            }
        }
    }
}
/** manifest 의 service.events 에 적은 소식인가 */
function isDeclaredEvent(declared, name) {
    return isServiceEventName(name) && (declared ?? []).includes(name);
}
/** 번들의 ctx.on — 선언하지 않은 소식은 던진다(올리는 쪽이 그 서비스를 실패로 처리) */
function subscribeDeclared(events, declared, name, handler) {
    if (!isDeclaredEvent(declared, name))
        throw new Error(`service event not declared: ${name}`);
    return events.on(name, handler);
}
/** 앱이 낸 소식 하나를 이 서비스에 줄 값으로 — 줄 것이 아니면 undefined.
 *  프로젝트를 모르는 소식은 scope: "app" 서비스만 · 프로젝트별 서비스는 소식의 폴더를 모르거나(닫힌 채 실패) 그 폴더에서 안 켜졌으면 받지 못한다 */
async function valueFor(scope, name, event, enabledIn) {
    if (isAppOnlyServiceEvent(name))
        return scope === 'app' ? event.data : undefined;
    if (scope !== 'app' && (event.directory === undefined || !(await enabledIn(event.directory))))
        return undefined;
    return { ...(event.directory !== undefined && { directory: event.directory }), ...event.data };
}
/** host.call 이 실패하면 던지는 오류 — code 는 패널 통로와 같은 오류 코드(PluginCallError) */
class ServiceCallError extends Error {
    code;
    constructor(code) {
        super(`service call failed: ${code}`);
        this.code = code;
        this.name = 'ServiceCallError';
    }
}
/** host.call 의 앞문 — 허용 목록 밖은 method-unknown, 프로젝트별 서비스는 폴더가 있고 그 프로젝트에서 켜졌어야 한다(아니면 not-on). 통과하면 undefined.
 *  진짜 호스트와 가짜 host 가 같은 판정을 쓴다 */
async function serviceCallGate(scope, method, directory, enabledIn) {
    if (!isServiceCallMethod(method))
        return 'method-unknown';
    if (directory === undefined)
        return scope === 'app' ? undefined : 'not-on';
    return (await enabledIn(directory)) ? undefined : 'not-on';
}
const OVERLAY_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
/** 덧씌움 경로 — 스킬 폴더 안 하위 경로(`references/guide.md`): 글자·숫자·. _ - 로 된 2~4단, .md 로 끝난다. 폴더 밖(..)·절대 경로·SKILL.md(1단이라 못 온다)는 undefined */
function skillOverlayPath(raw) {
    if (typeof raw !== 'string')
        return undefined;
    const parts = raw.split('/');
    if (parts.length < 2 || parts.length > 4 || !parts.every((part) => OVERLAY_SEGMENT.test(part) && part !== '..'))
        return undefined;
    return /\.md$/i.test(raw) ? raw : undefined;
}
/** 덧씌울 글 — 비어 있지 않은 글, 한 파일 상한(skillFileBytes) 이하. 아니면 ServiceCallError */
function skillOverlayText(raw) {
    if (typeof raw !== 'string' || raw.trim() === '')
        throw new ServiceCallError('params-invalid');
    if (new TextEncoder().encode(raw).length > EXTENSION_LIMITS.skillFileBytes)
        throw new ServiceCallError('file-too-large');
    return raw;
}
/** expose 한 이름 → 함수. 번들의 Service 바탕이 들고, 호스트가 부른다 */
class ServiceBaseCore {
    ctx;
    exposed = new Map();
    constructor(ctx) {
        this.ctx = ctx;
    }
    /** 패널 · 호스트가 부를 수 있는 메서드를 낸다 — 서비스가 내려가면 같이 사라진다 */
    expose(name, fn) {
        this.exposed.set(name, fn);
    }
}
/** expose 한 메서드를 부른다 — 낸 적 없는 이름은 던진다 */
function callExposed(exposed, name, params, call) {
    const fn = exposed.get(name);
    if (!fn)
        throw new Error(`service method unknown: ${name}`);
    return fn(params, call);
}
/** 지금 projectOn 을 불러 둔 프로젝트와 그 해제 함수 — projectOn 이 던져도 서비스 밖으로 새지 않고, 해제 함수가 던져도 나머지는 해제한다 */
class ProjectSet {
    id;
    projectOn;
    released = new Map();
    constructor(id, projectOn) {
        this.id = id;
        this.projectOn = projectOn;
    }
    list() {
        return [...this.released.keys()];
    }
    enable(directory) {
        if (this.released.has(directory))
            return;
        let release = () => undefined;
        try {
            const given = this.projectOn(directory);
            if (typeof given === 'function')
                release = given;
        }
        catch (error) {
            console.error(`[pluginServices] ${this.id} projectOn 실패`, error);
        }
        this.released.set(directory, release);
    }
    disable(directory) {
        const release = this.released.get(directory);
        if (!release)
            return;
        this.released.delete(directory);
        try {
            release();
        }
        catch (error) {
            console.error(`[pluginServices] ${this.id} 프로젝트 해제 실패`, error);
        }
    }
    disableAll() {
        for (const directory of this.list())
            this.disable(directory);
    }
    /** 켜진 프로젝트 집합을 맞춘다 — 늘어난 곳은 projectOn, 줄어든 곳은 해제 함수 */
    sync(now) {
        for (const directory of this.list())
            if (!now.has(directory))
                this.disable(directory);
        for (const directory of now)
            this.enable(directory);
    }
}
/** 도구 이름 규칙 — 소문자·숫자·`-`·`_`, 첫 글자 소문자 */
const SERVICE_TOOL_NAME = /^[a-z][a-z0-9_-]{0,39}$/;
const SERVICE_TOOL_DESCRIPTION_MAX = 4_000;
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** AI 에 보이는 도구 이름 — `<플러그인 id>_<이름>` */
function serviceToolFullName(id, name) {
    return `${id}_${name}`;
}
/** host.tools.register 인자 검사 — 틀린 곳이 있으면 그 글, 맞으면 undefined (진짜 호스트와 가짜 host 가 같은 검사를 쓴다) */
function serviceToolProblem(spec) {
    if (!isPlainObject(spec))
        return 'tool must be an object';
    const { name, description, inputSchema, run } = spec;
    if (typeof name !== 'string' || !SERVICE_TOOL_NAME.test(name))
        return 'tool.name must be lowercase letters, digits, "-" or "_" (start with a letter, up to 40 characters)';
    if (typeof description !== 'string' || description.trim() === '' || description.length > SERVICE_TOOL_DESCRIPTION_MAX)
        return 'tool.description must be a non-empty string (up to 4000 characters)';
    if (!isPlainObject(inputSchema) || inputSchema['type'] !== 'object' || (inputSchema['properties'] !== undefined && !isPlainObject(inputSchema['properties'])))
        return 'tool.inputSchema must be an object schema (type: "object")';
    if (typeof run !== 'function')
        return 'tool.run must be a function';
    return undefined;
}
/** host.panel.emit 의 앞문 — 이름은 `service.` 를 붙여 검사하고, 값은 JSON 으로 오갈 수 있게 복사한다(못 직렬화하거나 상한을 넘으면 던진다). 진짜 호스트와 가짜 host 가 같이 쓴다 */
function buildPanelPush(name, data, directory) {
    const event = `${SERVICE_PANEL_EVENT_PREFIX}${name}`;
    if (!isServicePanelEventName(event))
        throw new Error(`invalid panel event name: ${name}`);
    if (directory !== undefined && (typeof directory !== 'string' || directory === ''))
        throw new Error('panel.emit directory must be a non-empty string');
    let text;
    try {
        text = JSON.stringify(data);
    }
    catch {
        throw new Error('panel.emit data must be JSON-serializable');
    }
    if (text === undefined)
        throw new Error('panel.emit data must be JSON-serializable');
    if (new TextEncoder().encode(text).length > PANEL_PUSH_MAX_BYTES)
        throw new Error(`panel.emit data is too big (limit ${PANEL_PUSH_MAX_BYTES} bytes)`);
    return { event, data: JSON.parse(text), ...(directory !== undefined && { directory }) };
}
/** 지난 1초 안에 PANEL_PUSH_MAX_PER_SECOND 번을 넘으면 버린다 — 시계는 부르는 쪽이 준다 */
class PanelPushLimiter {
    recent = [];
    allow(now) {
        for (let first = this.recent[0]; first !== undefined && now - first >= 1000; first = this.recent[0])
            this.recent.shift();
        if (this.recent.length >= PANEL_PUSH_MAX_PER_SECOND)
            return false;
        this.recent.push(now);
        return true;
    }
}
/** host.fetch (#1614) — host.call('network.fetch') 를 Response 모양으로 감싼 것뿐이라 규칙이 그대로다: network 권한(있으면 사용자 허용 없이 어느 주소로든 — 어디로 보낼지는 플러그인 책임, #2829) ·
 *  앱 자신의 주소 거절 · http/https 만 · 기한 · 응답 크기 상한 · 같은 origin 리다이렉트만. 실패는 host.call 과 같은 ServiceCallError.
 *  서비스는 앱과 같은 프로세스라 직접 fetch·node:http 는 호스트가 못 막는다 — 설치 검사가 번들 글자로 그 흔적을 찾는다(serviceBundleScan.ts, 완전하지 않다) */
function serviceFetch(call) {
    return async (url, init = {}) => {
        const { directory, ...request } = init;
        const result = await call({ url: String(url), ...request }, directory);
        if (typeof result !== 'object' || result === null || !('status' in result) || !('body' in result) || typeof result.status !== 'number' || typeof result.body !== 'string')
            throw new Error('unexpected network.fetch reply');
        const headers = 'headers' in result && typeof result.headers === 'object' && result.headers !== null ? Object.fromEntries(Object.entries(result.headers).filter((entry) => typeof entry[1] === 'string')) : {};
        // 본문 없는 상태(204 · 205 · 304)는 body 를 주면 Response 가 던진다
        const noBody = result.status === 204 || result.status === 205 || result.status === 304;
        return new Response(noBody ? null : result.body, { status: result.status, headers });
    };
}

// --- shared/plugins/composerButton.ts
const BUTTON_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const isObjectArg = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
function titleProblem(title) {
    if (typeof title !== 'string' || title.trim() === '' || title.length > EXTENSION_LIMITS.composerTitleLength)
        return `title must be a non-empty string (up to ${EXTENSION_LIMITS.composerTitleLength} characters)`;
    return undefined;
}
function iconProblem(icon) {
    if (typeof icon !== 'string' || !/\.svg$/i.test(icon))
        return 'icon must be a path to an .svg file in the plugin folder';
    return undefined;
}
function liveProblem(live) {
    if (live === null)
        return undefined;
    if (!isObjectArg(live) || typeof live.text !== 'string')
        return 'live must be null or an object with text';
    if (live.tentative !== undefined && typeof live.tentative !== 'string')
        return 'live.tentative must be a string';
    if (live.directory !== undefined && typeof live.directory !== 'string')
        return 'live.directory must be a string';
    return undefined;
}
/** host.composer.register 인자 검사 — 틀린 곳이 있으면 그 글, 맞으면 undefined */
function composerButtonProblem(button) {
    if (!isObjectArg(button))
        return 'button must be an object';
    const { id, icon, title, action } = button;
    if (typeof id !== 'string' || !BUTTON_ID.test(id))
        return 'id must be letters, digits, "-" or "_" (start with a letter or digit, up to 40 characters)';
    if (typeof action !== 'string' || action === '')
        return 'action must be the name of an exposed method';
    return titleProblem(title) ?? iconProblem(icon);
}
/** host.composer.update 인자 검사 — 틀린 곳이 있으면 그 글, 맞으면 undefined */
function composerUpdateProblem(change) {
    if (!isObjectArg(change))
        return 'change must be an object';
    const { title, active, icon, live } = change;
    if (title !== undefined && titleProblem(title))
        return titleProblem(title);
    if (active !== undefined && typeof active !== 'boolean')
        return 'active must be a boolean';
    if (icon !== undefined && iconProblem(icon))
        return iconProblem(icon);
    if (live !== undefined)
        return liveProblem(live);
    return undefined;
}
/** update 뒤에 버튼이 쥘 실시간 글 — 꺼진 버튼 · null · 빈 글이면 없음. 상한을 넘으면 던지지 않고 끝(가장 최근 글)만 남긴다: 자라는 글이라 도중에 실패하면 안 된다 */
function nextComposerLive(now, change, active) {
    const live = change.live === undefined ? now : change.live;
    if (!active || !live)
        return undefined;
    const { composerLiveLength } = EXTENSION_LIMITS;
    const text = live.text.slice(-composerLiveLength);
    const tentative = (live.tentative ?? '').slice(-composerLiveLength);
    if (text.trim() === '' && tentative.trim() === '')
        return undefined;
    return { text, ...(tentative !== '' && { tentative }), ...(live.directory !== undefined && { directory: live.directory }) };
}

// --- shared/plugins/process.ts
// 별도 프로세스 실행 (host.process, #2823) — 무거운 일(네이티브 추론 등)을 앱 밖 프로세스에서 돌려, 그 프로세스가 죽어도 앱은 산다.
// 앱의 Node 로 플러그인 폴더 안 스크립트를 띄우고(Electron utilityProcess), 메시지는 구조화 복제 값(Float32Array 포함)으로 오간다.
// Node 를 모른다 — 메인 · 가짜 host 가 같이 쓴다
/** 근거: 리더 결정(#2823) — 플러그인 하나가 동시에 띄울 수 있는 프로세스 수 */
const SERVICE_PROCESS_LIMIT = 2;
/** fork 의 options.args 가 받을 만한 모양인가 — 없거나 글 목록 */
function isProcessArgs(value) {
    return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === 'string'));
}

// --- shared/plugins/compose.ts
// chat.compose 의 인자 (#557 · #2820) — 진짜 호출 표(calls/chat.ts)와 가짜 host 가 같이 쓴다. scripts/generate-plugin-sdk.mjs 가 가짜 host 와 함께 묶는다
/** 지금 보는 대화에 쓰기(target 'current')의 허용 기한 — 입력창 버튼 action 은 누른 뒤 이만큼까지(그 전에 끝나면 끝날 때까지), 마이크는 닫힌 뒤 이만큼 더 (리더 결정 2026-12-02).
 *  근거: 받아쓰기를 마무리해 넣을 몫이고, 끝나지 않는 action 으로 허용이 계속 열리지 않게 */
const COMPOSE_CURRENT_GRACE_MS = 30_000;
/**
 * chat.compose 의 인자 — 모양이 틀리면 undefined(params-invalid). text 는 비지 않은 글(상한 composeChars), send 는 boolean.
 * target 이 없으면 새 대화라 insert 를 받지 않는다(전에 없던 칸). target 'current' 는 insert 'cursor' 와 send true 중 하나만
 */
function parseComposeParams(params) {
    if (typeof params !== 'object' || params === null)
        return undefined;
    const text = Reflect.get(params, 'text');
    const send = Reflect.get(params, 'send');
    const target = Reflect.get(params, 'target');
    const insert = Reflect.get(params, 'insert');
    if (typeof text !== 'string' || text.trim() === '' || text.length > EXTENSION_LIMITS.composeChars)
        return undefined;
    if (send !== undefined && typeof send !== 'boolean')
        return undefined;
    if (target === undefined)
        return insert === undefined ? { text, send: send === true } : undefined;
    if (target !== 'current' || (insert !== undefined && insert !== 'cursor') || (insert === 'cursor') === (send === true))
        return undefined;
    return { text, send: send === true, target, ...(insert === 'cursor' && { insert }) };
}

// --- shared/plugins/serviceHostFake.ts
export function createFakeHost(options = {}) {
    const id = options.id ?? 'fake-service';
    const scope = options.scope ?? 'project';
    const declaredEvents = options.events ?? [];
    const declaredInject = options.inject ?? [];
    const settings = { ...options.settings };
    const events = new ServiceEvents();
    const callLog = [];
    const cleanups = [];
    const enabled = new Set();
    const dbLimits = { ...SERVICE_DB_LIMITS, ...options.dbLimits };
    const memoryDb = new MemoryDocStore(dbLimits);
    let inner;
    let projectSet;
    const enabledIn = async (directory) => scope === 'app' || enabled.has(directory);
    const logger = Object.assign((_name) => logger, { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined });
    const injected = {};
    for (const key of declaredInject)
        injected[key] = options.services?.[key];
    const ctx = {
        ...injected,
        on: (name, handler) => {
            const off = subscribeDeclared(events, declaredEvents, name, handler);
            cleanups.push(off);
            return off;
        },
        get: (key) => (isInjectKey(key) && declaredInject.includes(key) ? options.services?.[key] : undefined),
        effect: (setup) => {
            const cleanup = setup();
            if (typeof cleanup === 'function')
                cleanups.push(cleanup);
        },
        logger,
    };
    const locales = [];
    const grammarList = [];
    const tools = new Map();
    const mcpServers = [];
    const pushed = [];
    const pushLimiter = new PanelPushLimiter();
    const skills = [];
    const agents = [];
    const servers = [];
    const composerButtons = new Map();
    let microphone;
    const processes = [];
    /** 열려 있던 마이크가 마지막으로 닫힌 시각 — 닫힌 뒤 30초도 chat.compose 의 target 'current' 를 통과시킨다 (#2820) */
    let microphoneClosedAt;
    /** 닫고 닫기 전의 마이크를 돌려준다 — 닫힘 알림(onClose)은 부르는 쪽이 정한다(서비스가 내려가며 닫을 때는 부르지 않는다, #2821) */
    const closeMicrophone = () => {
        const open = microphone;
        if (open)
            microphoneClosedAt = Date.now();
        microphone = undefined;
        return open;
    };
    const composingByMicrophone = () => microphone !== undefined || (microphoneClosedAt !== undefined && Date.now() - microphoneClosedAt < COMPOSE_CURRENT_GRACE_MS);
    /** 도는 입력창 버튼 action 의 누른 시각들 — chat.compose 의 target 'current' 는 누른 뒤 30초까지(그 전에 끝나면 끝날 때까지)나 마이크가 열린 동안(닫힌 뒤 30초 포함)만 (#2820) */
    const presses = [];
    const composingByPress = () => presses.some((at) => Date.now() - at < COMPOSE_CURRENT_GRACE_MS);
    /** 패널에서 사용자가 누른 것처럼 부른(pressPanel) 마지막 시각 — sso.reauth 는 입력창 버튼 action 이 도는 동안이나 이 뒤 30초만 (#2830) */
    let panelPressedAt;
    const userActed = () => composingByPress() || (panelPressedAt !== undefined && Date.now() - panelPressedAt < SSO_REAUTH_PRESS_MS);
    /** 목록에 넣고 빼는 함수를 돌려준다 — 서비스를 내릴 때도 빠진다 */
    const track = (list, item) => {
        list.push(item);
        const off = () => {
            const at = list.indexOf(item);
            if (at >= 0)
                list.splice(at, 1);
        };
        cleanups.push(off);
        return off;
    };
    /** host.skills 의 readFile · writeFile · deleteFile — 폴더(dir)로 올린 스킬에만, 얹은 글은 메모리에 둔다(스킬 폴더에 든 원래 파일은 읽지 않는다) */
    const overlays = new Map();
    const overlayKey = (skill, relativePath) => {
        const rel = skillOverlayPath(relativePath);
        if (rel === undefined || !skills.some((item) => item.name === skill && 'dir' in item))
            throw new ServiceCallError('params-invalid');
        return `${skill}/${rel}`;
    };
    const overlayGate = async (directory) => {
        if (scope !== 'app' && (directory === undefined || !(await enabledIn(directory))))
            throw new ServiceCallError('not-on');
    };
    const skillOverlay = {
        readFile: async (skill, relativePath) => overlays.get(overlayKey(skill, relativePath)),
        writeFile: async (skill, relativePath, content, options) => {
            const text = skillOverlayText(content);
            const key = overlayKey(skill, relativePath);
            await overlayGate(options?.directory);
            overlays.set(key, text);
        },
        deleteFile: async (skill, relativePath, options) => {
            const key = overlayKey(skill, relativePath);
            await overlayGate(options?.directory);
            overlays.delete(key);
        },
    };
    const markdown = (kind, list, item) => {
        if (typeof item.name !== 'string' || item.name === '')
            throw new Error(`host.${kind}.register: name is required`);
        if (list.some((other) => other.name === item.name))
            throw new Error(`host.${kind}.register: duplicate name: ${item.name}`);
        return track(list, item);
    };
    const host = {
        Service: (ServiceBaseCore),
        id,
        dir: options.dir ?? '/fake/plugin',
        grammars: {
            register: (grammar) => {
                if (scope !== 'app')
                    throw new Error('host.grammars.register is only for services with scope "app"');
                if (grammarList.some((other) => other.id === grammar.id))
                    throw new Error(`host.grammars.register: duplicate grammar id: ${grammar.id}`);
                return track(grammarList, grammar);
            },
        },
        enabledIn,
        projects: async () => (scope === 'app' ? [] : [...enabled]),
        settings: async () => ({ ...settings }),
        locale: {
            register: (pack) => {
                if (scope !== 'app')
                    throw new Error('host.locale.register is only for services with scope "app"');
                locales.push(pack);
                const off = () => {
                    const at = locales.indexOf(pack);
                    if (at >= 0)
                        locales.splice(at, 1);
                };
                cleanups.push(off);
                return off;
            },
        },
        skills: {
            register: (skill) => markdown('skills', skills, skill),
            ...skillOverlay,
        },
        agents: { register: (agent) => markdown('agents', agents, agent) },
        lsp: {
            register: (server) => {
                if (servers.some((other) => other.languageId === server.languageId || other.extensions.some((ext) => server.extensions.includes(ext))))
                    throw new Error('host.lsp.register: languageId or extension already registered');
                return track(servers, server);
            },
        },
        async call(method, params, callOptions = {}) {
            const denied = await serviceCallGate(scope, method, callOptions.directory, enabledIn);
            if (denied)
                throw new ServiceCallError(denied);
            // 없앤 auth 'sso' (#2941) — 진짜 호출 표처럼 params-invalid. 토큰은 calls['sso.token'] 으로 흉내 낸다
            if (method === 'network.fetch' && typeof params === 'object' && params !== null && 'auth' in params && params.auth !== undefined)
                throw new ServiceCallError('params-invalid');
            if (method === 'sso.token' && ssoTokenFresh(params) === undefined)
                throw new ServiceCallError('params-invalid');
            // chat.compose — 진짜 호출 표와 같은 차례: 모양(params-invalid) 먼저, 그다음 지금 대화 허용(not-allowed)
            if (method === 'chat.compose') {
                const compose = parseComposeParams(params);
                if (!compose)
                    throw new ServiceCallError('params-invalid');
                if (compose.target === 'current' && !composingByPress() && !composingByMicrophone())
                    throw new ServiceCallError('not-allowed');
            }
            if (method === 'sso.reauth' && !userActed())
                throw new ServiceCallError('not-allowed');
            callLog.push({ method, params, ...(callOptions.directory !== undefined && { directory: callOptions.directory }) });
            const handler = isCallMethod(method) ? options.calls?.[method] : undefined;
            if (!handler && isDbCallMethod(method))
                return memoryDbCall(method, params, callOptions.directory);
            if (!handler)
                throw new ServiceCallError('io-failed');
            if (method !== 'sso.reauth')
                return handler(params, callOptions);
            // 누름 한 번에 브라우저 한 번 (#2830) — 진짜 앱처럼 연 뒤에는 패널 누름을 지운다
            const opened = await handler(params, callOptions);
            panelPressedAt = undefined;
            return opened;
        },
        tools: {
            register: (tool) => {
                const problem = serviceToolProblem(tool);
                if (problem !== undefined)
                    throw new Error(`invalid tool: ${problem}`);
                const name = serviceToolFullName(id, tool.name);
                if (tools.has(name))
                    throw new Error(`tool name already in use: ${name}`);
                tools.set(name, tool);
                const off = () => {
                    if (tools.get(name) === tool)
                        tools.delete(name);
                };
                cleanups.push(off);
                return off;
            },
        },
        mcp: {
            register: (server) => {
                if (typeof server !== 'object' || server === null || typeof server.command !== 'string' || server.command === '')
                    throw new Error('invalid mcp declaration: mcp.command');
                if (mcpServers.length > 0)
                    throw new Error('this plugin already has an MCP server');
                mcpServers.push(server);
                const off = () => {
                    const at = mcpServers.indexOf(server);
                    if (at >= 0)
                        mcpServers.splice(at, 1);
                };
                cleanups.push(off);
                return off;
            },
        },
        composer: {
            register: (button) => {
                const problem = composerButtonProblem(button);
                if (problem !== undefined)
                    throw new Error(`composer.register: ${problem}`);
                if (composerButtons.has(button.id))
                    throw new Error(`composer.register: duplicate id: ${button.id}`);
                const entry = { id: button.id, icon: button.icon, title: button.title, action: button.action, active: false };
                composerButtons.set(entry.id, entry);
                const off = () => {
                    if (composerButtons.get(entry.id) === entry)
                        composerButtons.delete(entry.id);
                };
                cleanups.push(off);
                return off;
            },
            update: (buttonId, change) => {
                const problem = composerUpdateProblem(change);
                if (problem !== undefined)
                    throw new Error(`composer.update: ${problem}`);
                const entry = composerButtons.get(buttonId);
                if (!entry)
                    throw new Error(`composer.update: unknown id: ${buttonId}`);
                if (change.title !== undefined)
                    entry.title = change.title;
                if (change.icon !== undefined)
                    entry.icon = change.icon;
                if (change.active !== undefined)
                    entry.active = change.active;
                const live = nextComposerLive(entry.live, change, entry.active);
                if (live)
                    entry.live = live;
                else
                    delete entry.live;
            },
        },
        microphone: {
            start: async (onChunk, startOptions) => {
                if (typeof onChunk !== 'function' || (startOptions?.onClose !== undefined && typeof startOptions.onClose !== 'function'))
                    throw new ServiceCallError('params-invalid');
                if (scope !== 'app' && (startOptions?.directory === undefined || !(await enabledIn(startOptions.directory))))
                    throw new ServiceCallError('not-on');
                if (options.microphoneError)
                    throw new ServiceCallError(options.microphoneError);
                if (microphone)
                    throw new ServiceCallError('microphone-busy');
                microphone = { onChunk, onClose: startOptions?.onClose };
                // 서비스가 내려가며 닫힐 때는 onClose 를 부르지 않는다 — 진짜 앱과 같다
                cleanups.push(() => void closeMicrophone());
            },
            stop: () => {
                const closed = closeMicrophone();
                // 진짜 앱처럼 서비스의 onClose 가 던져도 stop() 은 던지지 않는다 (#2825 리뷰)
                try {
                    closed?.onClose?.('stopped', new Float32Array(0));
                }
                catch { /* 진짜 앱도 삼키고 이어간다 */ }
            },
        },
        process: {
            fork: async (script, forkOptions) => {
                if (typeof script !== 'string' || script === '' || !isProcessArgs(forkOptions?.args))
                    throw new ServiceCallError('params-invalid');
                if (processes.filter((item) => item.running).length >= SERVICE_PROCESS_LIMIT)
                    throw new ServiceCallError('process-limit');
                const messageHandlers = [];
                const exitHandlers = [];
                const fake = {
                    script,
                    args: [...(forkOptions?.args ?? [])],
                    posted: [],
                    running: true,
                    send(message) {
                        if (!fake.running)
                            throw new Error('process has exited');
                        for (const handler of messageHandlers)
                            handler(structuredClone(message));
                    },
                    exit(code) {
                        if (!fake.running)
                            return;
                        fake.running = false;
                        for (const handler of exitHandlers)
                            handler(code);
                    },
                };
                processes.push(fake);
                // 서비스가 내려가면 진짜 앱처럼 끈다(kill 의 종료 코드는 흉내 내지 않고 0)
                cleanups.push(() => fake.exit(0));
                return {
                    post: (message) => {
                        if (fake.running)
                            fake.posted.push(structuredClone(message));
                    },
                    onMessage: (handler) => void messageHandlers.push(handler),
                    onExit: (handler) => void exitHandlers.push(handler),
                    kill: () => fake.exit(0),
                };
            },
        },
        panel: {
            emit: (name, data, emitOptions) => {
                const push = buildPanelPush(name, data, emitOptions?.directory);
                if (pushLimiter.allow(Date.now()))
                    pushed.push(push);
            },
        },
        fetch: serviceFetch((params, directory) => host.call('network.fetch', params, directory === undefined ? undefined : { directory })),
        db: serviceDb((method, params, directory) => host.call(method, params, directory === undefined ? undefined : { directory })),
    };
    /** db.* — 진짜 앱의 처리기(calls/db.ts)와 같은 검사 · 처리(docCall.ts). 이름 공간은 프로젝트 폴더(앱 전체 서비스는 하나) — 가짜는 실제 경로로 바꾸지 않는다 */
    function memoryDbCall(method, params, directory) {
        const call = parseDbCall(method, params, dbLimits);
        if (!call)
            throw new ServiceCallError('params-invalid');
        const result = runDbCall(memoryDb, scope === 'app' ? '' : (directory ?? ''), call, dbLimits);
        if (!result.ok)
            throw new ServiceCallError(result.error);
        return result.result;
    }
    function running() {
        if (!inner)
            throw new Error('mount(factory) first');
        return inner;
    }
    return {
        host,
        ctx,
        /** 번들의 기본 내보내기(host => class)로 서비스를 만든다 — 이미 켜 둔 프로젝트에는 projectOn 을 부른다 */
        mount(factory) {
            const Bundle = factory(host);
            const service = new Bundle(ctx);
            inner = service;
            projectSet = new ProjectSet(id, (directory) => service.projectOn?.(directory));
            if (scope !== 'app')
                for (const directory of enabled)
                    projectSet.enable(directory);
            return service;
        },
        /** 그 프로젝트에서 서비스가 켜졌다 — projectOn 을 부른다(scope: "app" 은 안 부른다) */
        enableProject(directory) {
            enabled.add(directory);
            if (scope !== 'app')
                projectSet?.enable(directory);
        },
        /** 그 프로젝트에서 꺼졌다 — projectOn 이 돌려준 해제 함수를 부른다 */
        disableProject(directory) {
            enabled.delete(directory);
            projectSet?.disable(directory);
        },
        /** projectOn 을 불러 둔 프로젝트 */
        projectsOn: () => projectSet?.list() ?? [],
        /** 앱이 소식을 냈다 — 진짜 호스트처럼 받기로 선언한 서비스에, 켜진 프로젝트 것만 준다 */
        async emit(name, payload = {}) {
            if (!isServiceEventName(name))
                throw new Error(`unknown service event: ${name}`);
            if (!isDeclaredEvent(declaredEvents, name))
                return;
            const { directory, ...data } = payload;
            const value = await valueFor(scope, name, { ...(directory !== undefined && { directory }), data }, enabledIn);
            if (value !== undefined)
                events.deliver(name, value);
            // 핸들러는 비동기일 수 있다 — 한 박자 기다려 서비스 안의 일이 끝나게 한다
            await Promise.resolve();
        },
        /** 패널의 service.call 처럼 expose 한 메서드를 부른다 — 결과는 JSON 으로 오간 값(undefined 는 null) */
        async call(name, params, call = {}) {
            const result = await callExposed(running().exposed, name, params, call);
            return result === undefined ? null : JSON.parse(JSON.stringify(result));
        },
        /** 사용자가 패널에서 눌러 보낸 service.call 처럼 부른다 — 그 뒤 30초 동안 sso.reauth 한 번이 not-allowed 없이 calls 로 간다(가면 누름을 지운다, #2830). fake.call 은 누르지 않은 호출이다 */
        async pressPanel(name, params, call = {}) {
            panelPressedAt = Date.now();
            const result = await callExposed(running().exposed, name, params, call);
            return result === undefined ? null : JSON.parse(JSON.stringify(result));
        },
        /** expose 한 이름 */
        names: () => [...running().exposed.keys()],
        /** host.call 로 부른 것의 기록 — 허용 앞문을 지난 것만 */
        calls: callLog,
        /** host.panel.emit 으로 밀어 보낸 소식 — 이름은 `service.<이름>`, 값은 JSON 으로 복사된 것(상한을 넘은 것은 버려져 없다) */
        pushes: () => [...pushed],
        /** host.settings 가 돌려주는 값 — 바꾸면 다음 호출부터 반영 */
        settings,
        /** host.locale.register 로 올려 둔 언어 팩 — 해제하면 빠진다 */
        locales: () => [...locales],
        /** host.grammars.register 로 올려 둔 문법 — 해제하면 빠진다 */
        grammars: () => [...grammarList],
        /** host.tools.register 로 올려 둔 AI 도구 — 해제하거나 서비스를 내리면 빠진다 */
        tools: () => [...tools].map(([name, { description, inputSchema }]) => ({ name, description, inputSchema })),
        /** AI 가 그 도구를 부른 것처럼 run 을 부른다 — 진짜 앱처럼 그 프로젝트에서 서비스가 켜져 있어야 보인다(아니면 없는 도구) */
        async callTool(name, args, call) {
            const tool = tools.get(name);
            if (!tool || !(await enabledIn(call.directory)))
                throw new Error(`tool not available: ${name}`);
            return tool.run(args, call);
        },
        /** host.mcp.register 로 선언해 둔 MCP 서버 — 가짜 host 는 띄우지 않는다(선언 모양만 본다) */
        mcpServers: () => [...mcpServers],
        /** host.skills.register · agents.register · lsp.register 로 올려 둔 것 — 해제하면 빠진다 */
        skills: () => [...skills],
        agents: () => [...agents],
        lspServers: () => [...servers],
        /** 마이크가 열려 있나 (host.microphone.start 뒤 stop · dispose 전) */
        microphoneOpen: () => microphone !== undefined,
        /** 마이크에 소리 조각이 들어온 것처럼 서비스의 onChunk 를 부른다 — 열려 있지 않으면 던진다. 진짜 앱은 16kHz 1채널 float(-1..1), 보통 0.1초(1600표본) */
        pushMicrophone(samples) {
            if (!microphone)
                throw new Error('microphone is not open');
            microphone.onChunk(samples);
        },
        /** 앱이 마이크를 닫은 것처럼 서비스의 onClose 를 부른다(user · hidden · locked · device · project-off …) — tail 은 닫히기 직전 남은 조각(안 주면 빈 것). 열려 있지 않으면 던진다.
         *  가짜 host 의 stop() 은 빈 tail 로 'stopped' 를 곧바로 알린다(진짜 앱은 창이 남은 조각을 넘긴 뒤 알린다) */
        closeMicrophone(reason, tail = new Float32Array(0)) {
            const open = closeMicrophone();
            if (!open)
                throw new Error('microphone is not open');
            open.onClose?.(reason, tail);
        },
        /** host.process.fork 로 띄운 프로세스 — 띄운 순서대로, 끝난 것도 남는다(running 이 false) */
        processes: () => [...processes],
        /** host.composer.register 로 올려 둔 입력창 버튼 — 걷거나 서비스를 내리면 빠진다 */
        composerButtons: () => [...composerButtons.values()].map((button) => ({ ...button })),
        /** 사용자가 그 버튼을 누른 것처럼 action 을 부른다 — 진짜 앱처럼 그 대화의 프로젝트 폴더가 directory 로 가고, 그 프로젝트에서 켜져 있어야 보인다(아니면 던진다).
         *  action 이 도는 동안(누른 뒤 30초까지)은 chat.compose 의 target 'current' 가 not-allowed 없이 calls 로 간다 */
        async pressComposerButton(buttonId, call) {
            const button = composerButtons.get(buttonId);
            if (!button || !(await enabledIn(call.directory)))
                throw new Error(`composer button not available: ${buttonId}`);
            const at = Date.now();
            presses.push(at);
            try {
                const result = await callExposed(running().exposed, button.action, null, { directory: call.directory });
                return result === undefined ? null : JSON.parse(JSON.stringify(result));
            }
            finally {
                presses.splice(presses.indexOf(at), 1);
            }
        },
        /** 서비스를 내린다 — 켜 둔 프로젝트의 해제 함수 · ctx.effect 의 정리 · 소식 구독 해제 */
        async dispose() {
            projectSet?.disableAll();
            for (const cleanup of cleanups.splice(0).reverse())
                await cleanup();
            inner = undefined;
        },
    };
}
function isCallMethod(method) {
    return isServiceCallMethod(method);
}
function isInjectKey(key) {
    return SERVICE_INJECT_ALLOWLIST.some((allowed) => allowed === key);
}
