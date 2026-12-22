[← 가이드 목록](../README.md)

# litectl 로 내 플러그인 올리기

내 PC 에서 litectl 을 설치하고, 만든 플러그인 zip 을 사내 배포 서버(dell)에 직접 올립니다. 서버 PC 에 들어갈 필요가 없습니다.

*약 10분 · litectl · 서명 키*

## 먼저 알아 둘 것

- 올리는 사람은 팀이 같이 쓰는 **서명 키 파일 하나**(`release-1.pem`)가 필요합니다. 키를 가진 사람에게서 **직접(USB 등)** 받습니다. 메신저 · 메일로 받지 않고, git 저장소 안에 두지 않습니다.
- 같은 키를 쓰기 때문에 누가 올렸는지는 서명으로 구분되지 않습니다. 올린 사람은 `--changes` 글에 적어 두면 좋습니다.
- 서버 주소: 읽기 `http://10.250.121.100:4702`, 올리기 `http://10.250.121.100:4703`.

## 처음 한 번 (PC 마다) — 키를 먼저, 설치는 그다음

설치 스크립트가 키 파일(`~/.litectl/release-1.pem`)이 **있을 때** 올리기용 환경변수까지 `~/.zshrc` 에 자동으로 넣습니다. 그래서 순서가 중요합니다.

### 1. 키 파일 두기

받은 `release-1.pem` 을 `~/.litectl/` 에 넣고 권한을 줄입니다.

```sh
mkdir -p ~/.litectl
mv ~/Downloads/release-1.pem ~/.litectl/
chmod 600 ~/.litectl/release-1.pem
```

### 2. litectl 설치 (환경변수 자동 설정)

맥 · 리눅스 (관리자 권한 불필요):

```sh
curl -fsSL http://10.250.121.100:4702/litectl.sh | sh
```

- `~/bin/litectl` 에 깔리고, `~/.zshrc` 에 `PATH` · `LITECTL_SERVER` · `LITECTL_SIGN_KEY` · `LITECTL_KEY_ID` · `LITECTL_IMPORT_URL` 이 **없는 것만** 들어갑니다(여러 번 돌려도 안전합니다).
- 마지막에 서버 상태가 나오면 통신이 된 것입니다.
- 키를 나중에 받았다면 1번을 한 뒤 이 명령을 **다시 한 번** 실행하세요. 빠진 줄이 채워집니다.
- 윈도우는 `sh` 가 없어서 `http://10.250.121.100:4702/litectl/litectl-windows-amd64.exe` 를 직접 받고, 환경변수는 윈도우 환경변수에 같은 이름으로 직접 넣습니다.

### 3. 확인

**새 터미널**에서:

```sh
echo $LITECTL_SIGN_KEY $LITECTL_KEY_ID $LITECTL_IMPORT_URL     # 값 3개가 나와야 함
litectl status                                                  # 서버 버전이 나와야 함
```

값이 비어 있으면 올리지 마세요. 서명 없이 올라가 카탈로그가 서명 없음이 됩니다(`"서명이 없습니다"` 경고).

## 올릴 때마다

플러그인 만들기는 [첫 패널](first-panel.md) · [서비스](service-plugin.md) 가이드를, zip 만드는 법은 [서버로 내보내기](publish.md)를 봅니다. zip 의 맨 위에 `plugin.json` 이 있어야 합니다.

### 1. 올리기

```sh
litectl pack plugin 내플러그인-0.1.0.zip --category dev-tool --changes "바뀐 점 한 줄" --push
```

- `--category` 는 `game` · `dev-tool` · `locale` 중 하나입니다.
- 출력에 `"signature": "확인함"` 이 있고 `"서명이 없습니다"` 경고가 **없어야** 합니다. 있으면 위 "처음 한 번" 3번을 다시 봅니다.
- 한 번 올린 버전은 다시 올리지 않습니다. 고치면 `plugin.json` 의 `version` 을 올립니다.

### 2. 반영 확인

```sh
litectl plugins        # 내 id 와 version 이 보여야 함
```

앱의 [플러그인 둘러보기]에서 [새로 확인]을 누르면 [설치 가능]에 보입니다.

## 안 될 때

| 증상 | 원인 · 해결 |
|---|---|
| `litectl: command not found` | 새 터미널을 열거나 `source ~/.zshrc`. 급하면 `~/bin/litectl` 로 실행 |
| `서버 주소가 필요합니다` | `LITECTL_SERVER` 가 없음 — 2번 설치를 다시 실행하거나 `~/.zshrc` 에 `export LITECTL_SERVER=http://10.250.121.100:4702` |
| `서명이 없습니다` 경고 | `LITECTL_SIGN_KEY` · `LITECTL_KEY_ID` 가 비어 있음 — 키를 `~/.litectl/` 에 두고(1번) 설치 명령을 다시 실행(2번), 새 터미널에서 확인(3번). 급하면 `~/.zshrc` 에 4줄을 직접 넣어도 됨 |
| 올리기 연결 실패 | `LITECTL_IMPORT_URL`(:4703)이 맞는지, 사내망인지 확인 |
| 앱에서 설치가 거절됨 | [막혔을 때](troubleshooting.md) 의 오류 코드 |

## 내리기 · 롤백

litectl 에는 없습니다. 키 · 서버를 가진 관리자가 dell 에서 `litecode-deploy plugin remove <id>` · `plugin rollback <순번>` 을 합니다([서버로 내보내기](publish.md)).

## 확인하지 못한 것

`litectl pack plugin` 은 이 PC 에서 올라가기는 했으나 끝까지 정상(서명 포함) 확인한 적은 없습니다. 오류가 나면 출력을 그대로 관리자에게 보여 주세요.
