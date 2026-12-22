---
name: litectl-guide
description: Guide and run litectl against the in-house deploy server (dell, http://10.250.121.100:4702) — install, read-only checks (status / plugins / download), publishing a plugin (pack plugin --push), publishing a desktop build (pack desktop --push), rollback and delete. Use when the user asks "litectl 설치", "litectl 어떻게 써", "플러그인 서버에 올려", "배포 서버에 발행", "데스크톱 설치본 올려", "dell 에 배포", "litectl status", or how to publish to the litecode-deploy server. Runs the install and read-only commands when asked; runs a publish (--push), rollback or delete only after showing the exact command and getting the user's explicit confirmation.
---

# litectl 안내 · 실행

사용자의 언어(보통 한국어)로 답한다. 사용자가 무엇을 하려는지 먼저 파악해 **필요한 절만** 다룬다. "설치해 줘" · "올려 줘" 처럼 실행을 부탁받으면 아래 절의 명령을 셸 도구로 직접 실행하고, 설명만 부탁받으면 보여 주기만 한다. 서버 주소 · 키 경로는 아래 값이 기본이며, 사용자가 다른 값을 말하면 그것을 따른다.

- 서버(dell): 읽기 `http://10.250.121.100:4702`, 발행 받는 곳 `http://10.250.121.100:4703`
- 서명 키: `~/.litectl/release-1.pem` (키 ID `release-1`) — 키 파일이 있는 PC 에서만 발행된다. 키 내용은 읽거나 출력하지 않는다.

## 1. 설치

맥 · 리눅스 (관리자 권한 불필요 — `~/bin` 에 설치, sha256 확인, 셸 설정에 `PATH` 와 `LITECTL_SERVER` 추가):

```sh
curl -fsSL http://10.250.121.100:4702/litectl.sh | sh
```

설치 뒤 **새 터미널을 열거나 `source ~/.zshrc`** 를 해야 적용된다.

윈도우는 `sh` 가 없어 직접 받는다: `http://10.250.121.100:4702/litectl/litectl-windows-amd64.exe`

## 2. 읽기 전용 명령 (토큰 불필요)

| 명령 | 보여 주는 것 |
|---|---|
| `litectl status` | 최신 버전 · sequence · 플랫폼별 크기 · 해시 |
| `litectl plugins` | 플러그인 카탈로그 |
| `litectl download [--platform win-x64]` | 최신 설치본 받기 |

## 3. 플러그인 발행 — 서명 번들을 :4703 으로 push

dell 은 원격 publish(`--upload-token-file`)가 꺼져 있어 쓸 수 없다. 서명 번들을 만들어 push 한다.

```sh
export LITECTL_SERVER=http://10.250.121.100:4702 \
       LITECTL_SIGN_KEY=~/.litectl/release-1.pem \
       LITECTL_KEY_ID=release-1 \
       LITECTL_IMPORT_URL=http://10.250.121.100:4703
litectl pack plugin <zip> --category <분류> --changes "글" --push
```

- 나눠서 하려면: `--out plugin.tar.gz` 로 만든 뒤 `litectl push plugin.tar.gz`
- 선택: `--changes-file <파일>`(업데이트 글), `--platform <키>`(플랫폼 전용)
- 올린 뒤 `litectl plugins` 로 반영됐는지 확인한다.
- plugins 저장소 안이면 사람이 따라 하는 절차는 `docs/guides/litectl-publish.md`, zip 만들기 · 분류 · 버전 규칙은 `docs/guides/publish.md` 가 정본이다 — 다르면 그쪽을 따른다.

### 처음 발행하는 PC 설정 — "설정해 줘" 라고 하면 AI 가 한다

팀이 공유하는 서명 키 한 벌(`release-1.pem`)을 쓴다. 사용자가 "litectl 설정해 줘" · "발행 준비해 줘" 라고 하면 묻지 말고 아래를 순서대로 직접 하고 결과만 알린다.

1. litectl 이 없으면 1절로 설치한다(`~/bin/litectl`).
2. `~/.litectl/release-1.pem` 이 있는지 본다. **없으면 여기서 멈추고** "팀에서 키 파일을 직접(USB 등) 받아 `~/.litectl/` 에 넣어 주세요" 라고만 안내한다. 키는 만들거나 대신 구해 오지 않는다.
3. 있으면 `chmod 600 ~/.litectl/release-1.pem` 을 한다.
4. `~/.zshrc` 에서 아래 4개 중 **빠진 것만** 덧붙인다(이미 있으면 건드리지 않는다). 설치 스크립트(1절)가 키가 있을 때 이미 넣었을 수 있으니 먼저 확인한다.
   ```sh
   export LITECTL_SERVER=http://10.250.121.100:4702
   export LITECTL_SIGN_KEY=$HOME/.litectl/release-1.pem
   export LITECTL_KEY_ID=release-1
   export LITECTL_IMPORT_URL=http://10.250.121.100:4703
   ```
5. `zsh -ic 'echo $LITECTL_SIGN_KEY $LITECTL_KEY_ID $LITECTL_IMPORT_URL'` 로 새 셸에서 값이 나오는지 확인하고, `~/bin/litectl --server http://10.250.121.100:4702 status` 로 서버와 닿는지 본다.
6. "설정 끝. 새 터미널을 열면 적용됩니다. 이제 zip 을 주시면 올려 드립니다" 라고 알린다.

이후 "이 zip 올려 줘" 라고 하면 3절 명령을 만든다(확인 뒤 실행 — 아래 "실행할 때").
공용 키라 누가 올렸는지는 서명으로 구분되지 않는다. 한 번 올린 버전은 다시 올리지 않고, 고치면 version 을 올린다.

## 4. 데스크톱 설치본 발행

```sh
litectl pack desktop --version X --notes "글" --push \
  litecode-mac-arm64.zip litecode-mac-x64.zip litecode-win-x64.exe
```

서명 키(`~/.litectl/release-1.pem`)가 있는 PC 에서만 된다.

## 5. 되돌리기 · 삭제

litectl 에는 서버 롤백 · 삭제가 없다. dell 에서 직접 한다 (`--user 1001:1001` 필요):

```sh
docker run … litecode-deploy:local rollback|delete <버전> --data /data
```

## 실행할 때

- **설치(1절) · 읽기 전용 명령(2절)** 은 부탁받으면 바로 실행한다. 설치 전에 `command -v litectl` 로 이미 있는지 먼저 보고, 있으면 `litectl status` 로 서버와 닿는지만 확인한다. 설치 뒤에는 새 터미널이 필요하다고 알린다(이 대화의 셸에는 PATH 가 아직 없을 수 있으니 `~/bin/litectl` 로 확인).
- **발행(3 · 4절)** 은 서버로 나가는 일이다. 실행 전에 ① 올릴 파일 · 분류 · 버전 · 바뀐 글, ② 실제로 돌릴 명령 전체를 보이고 **사용자가 확인한 뒤에만** 실행한다. 확인은 그 발행 한 번에만 유효하다. 올린 뒤에는 `litectl plugins`(데스크톱이면 `litectl status`)로 반영을 확인해 결과를 그대로 알린다.
- **롤백 · 삭제(5절)** 은 dell 에서만 되고 되돌리기 어렵다. 이 PC 가 dell 이 아니면 명령만 보여 주고 실행하지 않는다.
- 키 파일(`*.pem`) 내용은 읽거나 출력하지 않고, 메신저 · 메일 · 대화에 붙여 넣으라고 하지 않는다. 키가 없거나 `LITECTL_SIGN_KEY` · `LITECTL_KEY_ID` 가 비어 있으면 발행하지 말고 위 "처음 발행하는 PC 설정"을 진행한다(키 파일이 없으면 받아 오라고 안내).

## 지킬 것
- 이 안내의 발행 명령(`pack plugin`)은 실제 dell 로 끝까지 돌려 본 적이 없다. 실패하면 오류 그대로를 보여 주고 `litectl --help` 로 대조한다 — 추측으로 옵션을 만들지 않는다.
