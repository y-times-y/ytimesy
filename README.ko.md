<div align="center">

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · **한국어** · [Português (Brasil)](README.pt-BR.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/mark-light.svg">
  <img src="public/brand/mark-dark.svg" alt="ytimesy" width="72">
</picture>

# ytimesy

### 이미 쓰고 있는 요금제로 움직이는 코딩 에이전트 팀.

<a href="https://ytimesy.com/download/mac"><picture><source media="(max-width: 640px)" srcset="docs/images/download-mac-small.svg"><img src="docs/images/download-mac.svg" alt="macOS용 앱 다운로드"></picture></a> <a href="https://ytimesy.com/download/android"><picture><source media="(max-width: 640px)" srcset="docs/images/download-android-small.svg"><img src="docs/images/download-android.svg" alt="Android용 앱 다운로드"></picture></a> <a href="https://ytimesy.com/download/ios"><picture><source media="(max-width: 640px)" srcset="docs/images/download-ios-small.svg"><img src="docs/images/download-ios.svg" alt="iOS용 앱 다운로드"></picture></a>

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/8rhTdsrtGw)
[![Website](https://img.shields.io/badge/ytimesy.com-try%20it-black)](https://ytimesy.com)

[**웹사이트**](https://ytimesy.com) · [**Mac용 다운로드**](https://ytimesy.com/download/mac) · [**Android용 다운로드**](https://ytimesy.com/download/android) · [**iOS용 다운로드**](https://ytimesy.com/download/ios) · [**Discord**](https://discord.gg/8rhTdsrtGw) · [**아키텍처**](docs/architecture.md) · [**기여하기**](CONTRIBUTING.md)

**자체 하네스를, 이미 쓰고 있는 Claude, ChatGPT, Grok 요금제로.** 에이전트 팀을 내 Mac이나 ytimesy의 클라우드 머신에서 실행하고, 둘 다 어떤 브라우저나 Android 휴대폰에서든 제어하세요.

프로젝트마다 **Super agent**가 있어서 작업을 나누고, 진행 상황을 확인하고, 결정이 필요하면 물어봅니다.

<img src="docs/images/hero.webp" alt="Super agent가 스레드 세 개를 시작하고 오른쪽에 작업 중으로 표시됨. 스레드 하나를 열면 명령, 코드, 변경 내용, 통과한 테스트가 보임. Super agent로 돌아와 질문 하나에 답하면 세 개 모두 완료됨" width="900">

</div>

---

## 앱 다운로드

[**Mac용 다운로드**](https://ytimesy.com/download/mac) (Apple 실리콘용) · [Intel Mac](https://ytimesy.com/download) · [모든 버전](https://github.com/y-times-y/ytimesy/releases)

`.dmg`를 열고 ytimesy를 응용 프로그램 폴더로 드래그한 다음, 실행해서 로그인하세요. 앱은 스스로 업데이트됩니다. 새 버전이 준비되면 오른쪽 아래에 알림이 나타나 **Restart to update**(재시작하여 업데이트) 또는 **Remind me later**(나중에 알림)를 선택할 수 있습니다.

Android에서는 휴대폰으로 [Android 다운로드](https://ytimesy.com/download/android)를 여세요. iPhone과 iPad에서는 [iOS 다운로드](https://ytimesy.com/download/ios)를 열고 Apple의 TestFlight로 설치하세요. Windows와 Linux에서는 [웹 앱](https://ytimesy.com)을 사용하세요.

데스크톱 앱이 ytimesy에 더해 주는 기능:

- **내 컴퓨터에서 실행되는 채팅.** 내 Claude Code, ChatGPT 또는 API 키 로그인으로 실행되며, 채팅마다 별도의 git worktree와 브랜치를 사용하므로 작업 폴더가 깔끔하게 유지됩니다.
- **이전 세션 이어서 하기.** Claude Code, Codex, Gemini 세션을 일반 채팅으로 가져와, 다른 채팅처럼 검색하고 보관할 수 있습니다.
- **에이전트를 위한 내장 브라우저.** 로컬 앱이나 문서 페이지를 열어 살펴보고, 클릭하고, 입력하고, 스크린샷을 찍습니다. 그 과정을 그대로 지켜볼 수 있습니다.
- **메모리는 일반 파일로** 내 컴퓨터에 저장되고, 시각 자료(차트와 다이어그램)는 채팅 안에 그려집니다.
- **내 컴퓨터든 클라우드든.** 채팅을 클라우드로 옮기려면 에이전트에게 요청하면 됩니다. 에이전트가 계획을 세우고, 사용자가 승인한 뒤에야 업로드가 시작됩니다. ytimesy는 Mac 없이 클라우드만으로도 완전히 동작합니다. 클라우드 채팅은 클라우드 머신에서 실행되며, 언제든 어떤 브라우저에서든 사용할 수 있습니다.
- **원격으로 제어.** 앱이 실행 중이면 휴대폰을 포함한 어떤 브라우저에서든 Mac의 채팅을 열고 메시지를 보낼 수 있습니다. 무엇을 허용할지는 그 Mac의 앱에서 정합니다.

## 왜 ytimesy인가

### 자체 하네스를, 내 구독으로.

ytimesy는 다른 에이전트를 조작하는 화면이 아니라 그 자체가 에이전트입니다. 이미 결제 중인 ChatGPT나 Grok 요금제 또는 내 API 키로 동작합니다. Claude 요금제는 Claude Code를 통해 실행되며, 여기에 ytimesy의 도구가 추가됩니다.

<div align="center">
<img src="docs/images/harness.svg" alt="ChatGPT, Claude, Grok 요금제와 API 키가 ytimesy 하네스로 이어지고, 하네스가 작업을 나누고, 브라우저에서 시험하고, 실패한 체크를 고치고, 작업 방식을 기억함" width="900">
</div>

**파일 도구는 bash 하나.** 대부분의 코딩 에이전트는 모델에 read, write, edit도 줍니다. 우리는 이 도구들을 뺐습니다. 자체 테스트에서 네 모델은 bash만으로 같은 작업을 해냈고, 입력 토큰은 20~38% 줄었습니다. 파일 도구가 있든 없든 240회 실행이 모두 통과했습니다. [테스트 보기](https://ytimesy.com/blog/bash-only).

<div align="center">
<img src="docs/images/bash.svg" alt="실행당 입력 토큰, read, write, edit 포함과 bash만 사용 비교: GPT-6 Astra 24,091과 14,899, GPT-6.3 Astra 18,360과 12,368, Opus 5.5 25,674와 20,398, Opus 5.6 21,064와 16,945" width="900">
</div>

### 프로젝트마다 Super agent 하나

**Super agent**는 프로젝트의 모든 채팅을 조율합니다. 채팅을 지켜보다가 실패한 것은 다시 일하게 하고, 엇나간 것은 바로잡고, 결정이 필요하면 먼저 알려 줍니다. 이 채팅 하나에서 모든 채팅에 답할 수 있습니다.

<div align="center">
<img src="docs/images/super-agent.svg" alt="다섯 개 스레드 위에 있는 Super agent가 먼저 소식을 올림: 하나는 다시 작업 시작, 하나는 방향 수정, 하나는 완료, 하나는 사용자 확인 필요" width="900">
</div>

### 클라우드로 바꾸고, 노트북을 닫으세요.

토글 하나로 스레드가 Mac에서 전용 클라우드 머신으로 옮겨 갑니다. Mac이 꺼져 있어도 계속 작업합니다.

<div align="center">
<img src="docs/images/cloud.svg" alt="토글이 This computer에서 Cloud로 바뀌고, 스레드가 옮겨 가고, Mac이 닫혀도 작업이 계속됨" width="900">
</div>

- **병렬 에이전트, 각자의 머신.** 리드 에이전트가 계획을 세우고 작업을 나눕니다. 빌더들은 병렬로 코드를 작성하며, 각자 자신만의 작업 트리, 터미널, 미리보기를 갖춘 별도의 클라우드 머신에서 동작하므로 서로 충돌하지 않습니다.
- **실제 브라우저에서 테스트.** 검증 에이전트가 실행 중인 앱을 열어 직접 클릭해 보고, 스크린샷과 화면 녹화를 남깁니다.
- **결과를 직접 보여 줍니다.** 스크린샷, 화면 녹화, 테스트 결과가 작업물과 함께 제공되며, 완료된 턴은 각각 별도의 브랜치에 저장되므로 검토하거나, 방향을 바꾸거나, 롤백할 수 있습니다.
- **실패한 체크를 스스로 고칩니다.** 테스트가 실패하면 채팅이 이를 이어받아 계속 진행합니다.
- **작업 방식을 기억합니다.** "npm 말고 pnpm을 써"는 한 번 배우면 계속 기억합니다.
- **자리를 비워도 계속 일합니다.** 탭을 닫아도 작업은 계속되고, 나중에 다시 연결하면 됩니다.
- **내 구독이나 API 키를 그대로.** ChatGPT, Claude, Grok 구독 또는 내 API 키를 하나의 하네스(harness)에서 사용할 수 있습니다. 유료 추론으로 몰래 넘어가는 일은 없습니다.

### 없는 기능은 말만 하면 앱이 만듭니다.

데스크톱 앱의 채팅에서 원하는 변경을 에이전트에게 말하기만 하면 됩니다. 관리할 포크도, 빌드할 것도 없습니다.

<div align="center">
<img src="docs/images/looks.svg" alt="Super agent와 스레드가 있는 ytimesy 앱. 요청을 입력하면 앱 전체가 그 모습으로 바뀜: 거대한 행성, 만화 페이지, 여름 저녁, 16비트 마을, 그리고 다시 기본 모습" width="900">
</div>

- **모드는 앱 자체를 바꿉니다.** 새로운 모습, 패널, 버튼, 페이지 전체까지. 제한된 환경에서 실행되고, 선언한 것에만 접근하며, 같은 계정의 웹에서도 쓸 수 있습니다.
- **플러그인은 새로운 능력을 더합니다.** 파일 읽기, 명령 실행, 내 도구 사용 등. 내 컴퓨터에만 남고, 허용하기 전에는 실행되지 않습니다.
- **언제든 되돌릴 수 있습니다.** 모든 변경은 취소할 수 있습니다. 충돌한 모드는 마지막으로 정상 작동한 버전으로 돌아갑니다.

## ytimesy가 T3 Code, Orca와 다른 점

[T3 Code](https://github.com/pingdotgg/t3code)와 [Orca](https://github.com/stablyai/orca)는 다른 에이전트를 다루기 위한 컨트롤 화면입니다. Claude Code나 Codex처럼 사용자가 설치하고 로그인해 둔 에이전트 CLI를 실행하고, 이를 하나의 인터페이스로 묶어 줍니다. ytimesy는 그 자체가 에이전트입니다.

- **자체 하네스.** 모델을 소프트웨어 엔지니어로 만들어 주는 루프, 도구, 메모리, 체크는 모두 ytimesy 자체의 것입니다. 이들은 ChatGPT 또는 Grok 구독이나 내 API 키로 동작합니다. Claude 구독은 Claude Code 또는 Claude Agent SDK를 통해 실행되며, 여기에 ytimesy의 도구가 추가됩니다.
- **말만 하면 새 기능.** 앱에서 원하는 것을 말하면 패널, 페이지, 명령, 도구를 추가합니다. T3 Code에서는 에이전트가 앱의 모습을 바꿀 수 있고, 더 큰 변경은 직접 포크를 실행해야 합니다. Orca에는 설치하거나 직접 작성하는 플러그인이 있습니다.
- **클라우드 머신 포함.** 토글 하나로 스레드를 내 Mac에서 ytimesy가 제공하는 머신으로 옮기며, 컴퓨터가 꺼져 있어도 계속 작업합니다. T3 Code와 Orca도 노트북 밖에서 에이전트를 실행할 수 있지만, 직접 설정한 머신이나 클라우드 계정을 사용합니다.

이미 쓰고 있는 에이전트들을 하나의 인터페이스로 묶고 싶다면 두 도구 모두 좋은 선택이며, 둘 다 ytimesy에는 아직 없는 Windows, Linux 앱이 있습니다. 2026년 12월 27일 기준 각 프로젝트의 README와 문서를 바탕으로 비교했습니다.

## 동작 방식

```mermaid
flowchart LR
  You(["나"]) --> UI["웹 앱"]
  UI --> Edge["Cloudflare<br/>채팅당 Durable Object 하나"]
  Edge --> Models["내 모델<br/>구독 또는 API 키"]
  Edge --> VMs["클라우드 머신<br/>에이전트당 한 대"]
  VMs --> Out["동작하는 소프트웨어<br/>스크린샷과 동영상 포함"]
  Edge --> DB[("Postgres")]
```

채팅 하나는 Durable Object 하나가 소유합니다. Durable Object는 각 턴을 모델 스텝 단위로 하나씩 실행하고, 배포가 일어나도 실패하지 않고 이어서 진행합니다. 모든 에이전트는 프로젝트의 준비된 스냅샷에서 복사한 자신만의 머신을 받습니다. 시퀀스 다이어그램과 코드 맵을 포함한 전체 그림은 **[docs/architecture.md](docs/architecture.md)** 문서에 있습니다.

## 저장소 구조

| 경로 | 설명 |
|---|---|
| `src/` | 웹 앱(TanStack Start, React)과 서버: 하네스 루프, 도구, 어댑터 |
| `packages/ytimesy-cli` | `ytimesy` CLI. 로컬 에이전트 세션을 ytimesy로 옮깁니다 |
| `packages/desktop` | 데스크톱 앱(현재는 macOS만 지원): 웹 앱을 전용 창에서 띄우고, 내 컴퓨터에서 실행되는 채팅, 이전 세션 이어서 하기, 내 컴퓨터와 클라우드 사이의 채팅 이동을 지원합니다 |
| `src/local-sessions` | 로컬 세션 리더: Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Pi, Grok |
| `supabase/migrations` | 데이터베이스 스키마 |
| `wrangler.*.jsonc`, `infra/` | Cloudflare Workers 및 배포 설정 |
| `benchmarks/`, `evals/` | 벤치마크 및 평가 하네스 |
| `docs/` | 아키텍처와 설계 노트 |
| [`PLAN.md`](PLAN.md) | 제품 범위, 스택, 모듈 경계 |

## 시작하기

**사용해 보기:** 호스팅 버전은 베타 기간 동안 무료입니다: **[ytimesy.com](https://ytimesy.com)**.

**로컬 세션 옮기기:**

```sh
npx -y ytimesy@latest --help
```

[CLI README](packages/ytimesy-cli/README.md)를 참고하세요. Node.js 22.13 이상이 필요하며 macOS, Linux, Windows에서 동작합니다. [데스크톱 앱](packages/desktop/README.md)에서는 터미널 없이, 내 컴퓨터에 있는 세션 목록에서 같은 작업을 할 수 있습니다.

**코드 작업하기:**

```sh
git clone <this repository> ytimesy && cd ytimesy
corepack enable
pnpm install --frozen-lockfile
pnpm test        # vitest
pnpm lint        # biome
pnpm typecheck
```

> **셀프 호스팅은 아직 지원하지 않습니다.** 전체 앱을 실행하려면 Postgres 데이터베이스, Cloudflare Workers와 Durable Objects, Freestyle 계정, GitHub App이 필요하며, 설정 항목은 `.env.example`에 나와 있습니다. 개발 서버는 현재 메인테이너의 개발 환경에 연결되도록 되어 있습니다. 새로 클론한 상태에서 바로 실행할 수 있게 만드는 작업은 로드맵에 있으며, 도움을 환영합니다([CONTRIBUTING.md](CONTRIBUTING.md) 참고).

## 커뮤니티

질문, 아이디어, 만든 것 자랑, 설정 도움 요청은 여기에서: **[ytimesy Discord 참여하기](https://discord.gg/8rhTdsrtGw)**.

버그를 발견했나요? [이슈를 등록해 주세요](../../issues). 보안 문제를 발견했다면 공개적으로 올리지 말고 [SECURITY.md](SECURITY.md)의 안내를 따라 주세요.

## 기여하기

작고 범위가 분명한 풀 리퀘스트가 리뷰하기 가장 쉽습니다. 먼저 [CONTRIBUTING.md](CONTRIBUTING.md)와 [PLAN.md](PLAN.md)를 읽고, 큰 작업을 시작하기 전에 Discord에서 먼저 인사해 주세요.

## 라이선스

[MIT](LICENSE) © 2026 ytimesy

### 이름과 로고

MIT 라이선스는 소스 코드에만 적용되며 ytimesy의 이름, 워드마크, 로고, 앱 아이콘에는 적용되지 않습니다. 포크는 환영합니다. 공개할 때는 자신만의 이름, 로고, 아이콘을 사용하고, 비공식 프로젝트이며 ytimesy와 제휴하거나 ytimesy의 보증을 받지 않았음을 분명히 밝혀 주세요. 자세한 내용과 공식 링크: [TRADEMARK.md](TRADEMARK.md)(영어).

## 사용 통계와 크래시 리포트

데스크톱 앱은 문제를 찾고 고치는 데 도움이 되도록 기본적으로 사용 횟수 통계와 크래시 리포트를 공유합니다. 오류 리포트에는 메시지와 파일 경로가 포함되지 않습니다. 크래시 리포트에는 메모리 스냅샷이 포함될 수 있고, 여기에 채팅 텍스트가 들어 있을 수 있습니다. **Settings > Privacy**(설정 > 개인정보 보호)에서 언제든 끌 수 있습니다. EU, EEA, 영국, 스위스, 튀르키예, 대한민국, 퀘벡에서는 사용자가 직접 켜기 전까지 꺼진 상태로 유지됩니다. 자세한 내용: [docs/diagnostics.md](docs/diagnostics.md).
