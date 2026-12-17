# voice-input — 음성 입력

입력창의 마이크 버튼으로 말을 받아써 입력창에 넣고, 음성 대화로 말을 멈추면 저절로 보낸다. 앱에 있던 음성 입력(엔진 · 모델 약 263MB)을 설치본에서 빼려고 옮겨 온 플러그인이다 — 동작은 앱(desktop `src/services/speech/*` · `electron/speechWorker.ts` · `renderer/VoiceInput.tsx` · `voiceView.ts`)과 같게 옮겼다.

## 역할

- 하는 일: 입력창 버튼을 누르면 마이크를 열고, 받은 소리를 이 PC 안의 엔진(sherpa-onnx + SenseVoiceSmall int8 + Silero VAD)으로 실시간 받아쓴다.
  - 음성 대화(설정 기본 켬): 말을 멈추면(VAD 꺼짐 + 0.7초 카운트다운) 받아쓴 글만 보내고 마이크를 연 채 계속 듣는다. `/` · `!` 로 시작하는 말은 보내지 않고 입력창에 넣고 끈다. 그 대화의 답이 실패 · 중지로 끝나면 끈다. 120초 상한 전에 스트림만 다시 연다(그때 들은 글이 있으면 입력창에 넣고 끈다).
  - 받아쓰기(음성 대화 끔): 다시 누를 때까지 듣고(최대 120초) 받아쓴 글을 입력창에 넣는다.
  - 말하는 동안 받아쓴 글(확정 글 + 흐린 임시 글)을 누른 프로젝트의 입력창 위에 실시간으로 보인다(`host.composer.update` 의 `live`, desktop #2896). 입력창의 글은 건드리지 않고, 보내거나 넣으면 지운다. 이 자리가 없는 옛 앱에서는 보이지 않을 뿐 나머지는 같다.
  - 다시 누르면 어느 쪽이든 끄고, 아직 안 보낸 글은 입력창에 넣는다. 실패는 앱 알림으로 알린다(앱 문구 그대로).
- 앱에 닿는 자리: 서비스 · 입력창 버튼(`host.composer`, 녹음 중엔 `active` · 단계마다 툴팁 · 말하는 동안의 글) · 마이크(`host.microphone`) · 지금 보는 대화에 넣기 · 보내기(`chat.compose` 의 `target: 'current'`) · 지금 대화(`chat.current`) · 별도 프로세스(`host.process`) · 턴 끝 소식(`chat.turnEnded`) · 알림(`panel.notify`) · 설정 칸.
- 범위: `"app"` — 어느 프로젝트의 입력창에서나 같은 버튼.
- 권한:
  - `service` — 앱 안에서 도는 서비스를 담는다.
  - `microphone` — 앱이 녹음한 소리 조각을 받는다.
  - `chat` — 받아쓴 글을 지금 대화의 입력창 커서 자리에 넣거나 그 글만 보내고(`chat.compose`), 지금 대화를 알아 그 대화의 턴 끝(`chat.turnEnded`)을 본다.
  - `process` — 받아쓰기 엔진을 앱 밖 별도 프로세스로 띄운다(`host.process.fork`). 추론이 앱을 멈추거나 죽이지 않고, 엔진 메모리(1GB 안팎)가 앱 프로세스에 붙지 않는다.
- 설정 칸: `language`(한국어 · 영어 · 일본어 · 중국어 · 자동, 비우면 한국어 — 앱은 화면 언어를 썼지만 플러그인은 화면 언어를 모른다) · `autoSend`(켜기 · 끄기, 비우면 켬). 누를 때마다 읽는다.
- 남기는 값: 없다(설정 칸뿐).

## 구성

| 파일 · 폴더 | 하는 일 |
|---|---|
| `plugin.json` | manifest — `service`(`service.mjs`, 소식 `chat.turnEnded`) · 설정 칸 |
| `service/index.mjs` | 서비스 원본 — 버튼 `mic` 을 올리고 `expose('toggle')`(버튼 action, 패널 없음)으로 녹음을 켜고 끈다. 설정 · 툴팁 · 알림 글을 잇는다 |
| `service/voice.mjs` | 녹음 한 번의 흐름(앱 `VoiceInput.tsx` 의 상태 흐름) — 마이크 · 스트림 열기 · 말 끝 카운트다운 · 보내기 · 다시 열기 · 끄기 · 실패 |
| `service/speech.mjs` | 받아쓰기 스트림(앱 `speech.ts` 의 실시간 길) — 한 번에 하나, 조각 합치기, 기한(연 때부터 180초 · 정지 뒤 60초) |
| `service/workerPool.mjs` | 엔진 프로세스의 수명 — 처음 쓸 때 `host.process.fork('worker.mjs')` 로 띄우고 5분 쉬면 내린다 |
| `service/assets.mjs` | 엔진 · 모델 자리와 대조(크기 · sha256) — 처음 받아쓸 때 한 번 |
| `service/messages.mjs` | 툴팁 · 알림 글(앱 문구) |
| `engine/` | 워커와 시험이 같이 쓰는 순수한 부분 — VAD 창 · 확정 / 임시 글(`stream.mjs` · `audio.mjs`) |
| `worker/index.mjs` | 엔진 프로세스(utilityProcess, `process.parentPort`) — 자기 폴더(설치 폴더)의 `node_modules/sherpa-onnx-node` 를 `createRequire` 로 읽어 인식기 · VAD 를 만든다 |
| `icons/mic.svg` | 버튼 아이콘(앱 마이크 그림, 색은 앱이 칠한다) |
| `build.mjs` | `service.mjs` · `worker.mjs` 로 묶고 엔진 · 모델을 실어 플랫폼별 zip 을 만든다 |
| `fetch-speech.mjs` | 엔진 · 모델을 찾거나 받는다 — 앱과 같은 버전 · 무결성 값 |
| `tests/` | 가짜 host · 가짜 워커로 버튼 → 녹음 → 받아쓰기 → 넣기 · 보내기, 스트림 · 워커 수명 · 대조 |
| `changes.txt` | 설치 창에 보일 바뀐 것 |

zip 안: `plugin.json` · `icons/` · `service.mjs` · `worker.mjs` · `node_modules/{sherpa-onnx-node, sherpa-onnx-<os>-<cpu>}` · `models/{model.int8.onnx, tokens.txt, silero_vad.onnx}`.

## 개발

- 묶기: `node plugins/voice-input/build.mjs --platform <darwin-arm64|darwin-x64|win32-x64>` → `build/voice-input-<platform>.zip`. `--dir` 이면 `build/voice-input/`(없으면 이 PC 의 플랫폼).
  - 엔진 · 모델은 저장소에 넣지 않는다. 옆 desktop 이 받아 둔 `build/vendor/speech/<타깃>`(`LITECODE_DESKTOP` 또는 `../desktop`)이 크기 · sha256 · 버전이 맞으면 그 자리를 그대로 읽고, 없으면 `build/vendor/voice-input/<타깃>` 에 받는다(망 밖에서만). 묶을 때 263MB 를 복사하지 않고 하드 링크로 놓는다.
  - 크기(2026-12-02): 풀어서 darwin-arm64 275.5MB · darwin-x64 279.1MB · win32-x64 264.9MB, zip 약 178MB · 179MB · 177MB. 가장 큰 파일은 모델 239.2MB. 앱 한도(zip 400MB · 합계 600MB · 파일 300MB · 항목 2000개) 안이다.
- 테스트: `npm test -- --project voice-input` — 서비스는 esbuild 로 묶어 가짜 host 에 올리고(`fake.pushMicrophone` 으로 소리를 넣는다), 엔진은 가짜 워커(진짜 `speechEngine` + 가짜 VAD · 인식기)가 맡는다.
- 진짜 엔진 확인(수동): `build.mjs --dir` 뒤 가짜 host 에 `build/voice-input/service.mjs` 를 올리고 macOS `say -v Yuna` 로 만든 16kHz 한국어 소리를 0.1초씩 넣었다 — 음성 대화는 보내기(`send: true`), 받아쓰기는 넣기(`send: false`)로 글이 나왔고, 소리를 넣는 서비스 쪽 처리는 조각마다 1.4ms 이하였다(추론은 엔진 쪽 — 이때는 워커 스레드였다).
- 앱에서 못 본 것: Windows · Intel Mac 엔진.
- 한계(앱 쪽 호스트 API 가 모자라 앱과 다른 것):
  - 음성 대화 중에 다른 대화로 옮기면 그다음 말은 새로 본 대화로 간다(대화 바꿈 소식 `chat.composerChanged` 는 아직 쓰지 않는다). 보낼 수 없는 때(모델 없음 · 승인 / 질문 카드)는 앱이 `not-ready` 로 알리고 글은 입력창에 남는다.
  - 마이크가 앱 쪽에서 닫혀도(녹음 중 표시의 [멈추기] · 창 숨김 등) 알림이 없어(desktop #2821 이 머지되면 고친다) 버튼이 켜진 채로 남는다 — 다시 누르면 끄고 들은 글을 넣는다.
  - 음량 막대 · 카운트다운 띠 · Esc 취소를 그릴 자리가 없어 툴팁으로만 단계를 보인다.
- 배포: `host.process` · `target: 'current'` 가 든 앱(0.2.36)부터 설치된다 — 옛 앱은 `process` 권한을 몰라 설치를 거절한다. 올릴 때는 플랫폼마다 `npm run release -- voice-input --platform <platform>`.
