// 사용자에게 보이는 글 — 앱 음성 입력의 문구(desktop shared/i18n/ko 의 voice.* · speech.*)를 그대로 옮겼다. 플러그인은 화면 언어를 모르므로 한국어 한 벌이다.
// 툴팁(입력창 버튼 title)은 80자까지다.

export const TITLE = {
  idleChat: '음성 대화 — 말을 멈추면 저절로 보냅니다',
  idleDictate: '말로 입력 — 다시 누르면 받아쓴 글을 입력창에 넣습니다',
  requesting: '마이크를 여는 중…',
  listening: '듣는 중 — 말을 멈추면 보냅니다 (누르면 끝내기, 들은 글은 입력창에)',
  countdown: '곧 보냅니다 (누르면 보내지 않고 입력창에 남깁니다)',
  dictating: '듣는 중 — 누르면 받아쓴 글을 입력창에 넣습니다',
  sending: '보내는 중…',
  transcribing: '받아쓰는 중…',
}

/** 띠에 남던 한 줄 — 여기서는 앱 알림(panel.notify)으로 낸다. tone: info · error */
export const NOTICE = {
  // 받아쓰기 실패 (앱 voiceView REPLY_FAILURE)
  unavailable: '음성 입력을 쓸 수 없습니다 — 음성 파일이 없거나 손상됐습니다',
  busy: '앞선 받아쓰기가 끝나지 않았습니다. 잠시 뒤 다시 시도하세요',
  timeout: '받아쓰기가 제때 끝나지 않았습니다. 다시 시도하세요',
  invalid: '녹음하지 못했습니다. 다시 시도하세요',
  failed: '받아쓰지 못했습니다. 다시 시도하세요',
  // 마이크 — microphone-* 는 앱이 같은 문구로 알리므로 여기 없다
  'permission-missing': '마이크 권한이 없습니다 — 플러그인을 다시 설치해 마이크 권한을 허락해 주세요',
  'no-window': '녹음할 대화 창이 없습니다',
  'not-on': '이 프로젝트에서 음성 입력이 꺼져 있습니다',
  // 입력창에 넣기 · 보내기(chat.compose) 실패
  compose: '받아쓴 글을 입력창에 넣지 못했습니다',
  'no-conversation': '받아쓴 글을 넣을 대화가 없습니다 — 대화를 연 뒤 다시 누르세요',
  'read-only': '이 대화는 읽기 전용이라 받아쓴 글을 넣지 못했습니다',
  'not-ready': '지금은 보낼 수 없어 받아쓴 글을 입력창에 남겼습니다',
  // 음성 대화를 멈춘 사유 (앱 voice.chat.stop.*)
  trigger: '받아쓴 글이 / 나 ! 로 시작해 보내지 않았습니다 — 입력창에서 확인하세요',
  turnFailed: '답이 실패해 음성 대화를 멈췄습니다',
  turnInterrupted: '답을 멈춰 음성 대화를 껐습니다',
  tooLong: '말이 길어 보내지 않고 입력창에 넣었습니다 (음성 대화를 껐습니다)',
  dictateLimit: '녹음이 120초에 이르러 멈추고 받아쓴 글을 입력창에 넣었습니다',
}
