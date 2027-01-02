<div align="center">

[English](README.md) · **日本語** · [简体中文](README.zh-CN.md) · [한국어](README.ko.md) · [Português (Brasil)](README.pt-BR.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/mark-light.svg">
  <img src="public/brand/mark-dark.svg" alt="ytimesy" width="72">
</picture>

# ytimesy

### いま契約しているプランで動く、コーディングエージェントのチーム。

<a href="https://ytimesy.com/download/mac"><picture><source media="(max-width: 640px)" srcset="docs/images/download-mac-small.svg"><img src="docs/images/download-mac.svg" alt="macOS 版アプリをダウンロード"></picture></a> <a href="https://ytimesy.com/download/android"><picture><source media="(max-width: 640px)" srcset="docs/images/download-android-small.svg"><img src="docs/images/download-android.svg" alt="Android 版アプリをダウンロード"></picture></a> <a href="https://ytimesy.com/download/ios"><picture><source media="(max-width: 640px)" srcset="docs/images/download-ios-small.svg"><img src="docs/images/download-ios.svg" alt="iOS 版アプリをダウンロード"></picture></a>

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/8rhTdsrtGw)
[![Website](https://img.shields.io/badge/ytimesy.com-try%20it-black)](https://ytimesy.com)

[**Web サイト**](https://ytimesy.com) · [**Mac 版をダウンロード**](https://ytimesy.com/download/mac) · [**Android 版**](https://ytimesy.com/download/android) · [**iOS 版**](https://ytimesy.com/download/ios) · [**Discord**](https://discord.gg/8rhTdsrtGw) · [**アーキテクチャ**](docs/architecture.md) · [**コントリビューション**](CONTRIBUTING.md)

**独自のハーネスが、すでに契約している Claude、ChatGPT、Grok のプランで動きます。** エージェントのチームを Mac でも、ytimesy のクラウドマシンでも動かせ、どちらもブラウザや Android スマートフォンから操作できます。

プロジェクトごとに **Super agent** がつき、作業を振り分け、進み具合を確認し、判断が必要なときはあなたに尋ねます。

<img src="docs/images/hero.webp" alt="Super agent が 3 つのスレッドを開始し、右側に作業中と表示される。1 つのスレッドを開くと、コマンド、コード、差分、成功したテストが見える。Super agent に戻って質問に 1 つ答えると、3 つとも完了する" width="900">

</div>

---

## アプリをダウンロード

[**Mac 版をダウンロード**](https://ytimesy.com/download/mac)（Apple シリコン用）· [Intel Mac](https://ytimesy.com/download) · [すべてのバージョン](https://github.com/y-times-y/ytimesy/releases)

`.dmg` を開き、ytimesy を「アプリケーション」フォルダにドラッグして起動し、サインインします。アプリは自動でアップデートされます。新しいバージョンの準備ができると右下に通知が表示され、**Restart to update**（再起動してアップデート）か **Remind me later**（あとで通知）を選べます。

Android では、スマートフォンで [Android 版のダウンロード](https://ytimesy.com/download/android)を開いてください。iPhone と iPad では [iOS 版のダウンロード](https://ytimesy.com/download/ios)を開き、Apple の TestFlight からインストールしてください。Windows と Linux では [Web アプリ](https://ytimesy.com)を利用できます。

デスクトップアプリで ytimesy に加わる機能:

- **自分のコンピューター上で動くチャット。** Claude Code、ChatGPT、API キーのログイン情報を使って動きます。チャットごとに専用の git worktree とブランチが用意されるので、作業フォルダは汚れません。
- **以前のセッションを再開。** Claude Code、Codex、Gemini のセッションを通常のチャットとして取り込み、ほかのチャットと同じように検索やアーカイブができます。
- **エージェント用の内蔵ブラウザ。** ローカルのアプリやドキュメントのページを開き、画面を見て、クリックし、入力し、スクリーンショットを撮ります。その様子はそのまま見ていられます。
- **メモリはプレーンなファイル**としてコンピューター上に保存され、ビジュアル（グラフや図）はチャット内に描画されます。
- **自分のコンピューターでも、クラウドでも。** チャットをクラウドへ移すには、エージェントに頼むだけです。エージェントが計画を立て、あなたが承認して初めてアップロードが行われます。ytimesy は Mac がなくてもクラウドだけで使えます。クラウドのチャットはクラウドマシン上で動き、いつでも、どのブラウザからでも利用できます。
- **リモートで操作。** アプリの起動中は、スマートフォンを含むどのブラウザからでも Mac のチャットを開き、メッセージを送れます。何を許可するかは、その Mac のアプリで選べます。

## ytimesy を選ぶ理由

### 独自のハーネスを、あなたのサブスクリプションで。

ytimesy は、ほかのエージェントを操作する画面ではなく、それ自体がエージェントです。すでに契約している ChatGPT や Grok のプラン、または自分の API キーで動きます。Claude のプランは Claude Code 経由で動き、そこに ytimesy のツールが加わります。

<div align="center">
<img src="docs/images/harness.svg" alt="ChatGPT、Claude、Grok のプランと API キーが ytimesy のハーネスにつながり、ハーネスが作業を分割し、ブラウザで試し、失敗したチェックを直し、あなたのやり方を覚える" width="900">
</div>

**ファイル用のツールは bash だけ。** 多くのコーディングエージェントは、モデルに read、write、edit も渡します。ytimesy はそれらを外しました。私たちのテストでは、4 つのモデルが bash だけで同じ作業をこなし、入力トークンは 20〜38% 減りました。240 回の実行は、ファイルツールの有無にかかわらずすべて合格しています。[テストを見る](https://ytimesy.com/blog/bash-only)。

<div align="center">
<img src="docs/images/bash.svg" alt="1 回あたりの入力トークン。read、write、edit ありと bash のみの比較：GPT-6 Astra 24,091 と 14,899、GPT-6.3 Astra 18,360 と 12,368、Opus 5.5 25,674 と 20,398、Opus 5.6 21,064 と 16,945" width="900">
</div>

### プロジェクトごとに Super agent

**Super agent** は、プロジェクト内のすべてのチャットをまとめる調整役です。チャットを見守り、失敗したものは作業に戻し、脱線したものは軌道修正し、判断が必要なときは先に知らせてくれます。すべてのチャットに、このチャット 1 つから返答できます。

<div align="center">
<img src="docs/images/super-agent.svg" alt="5 つのスレッドの上に Super agent があり、頼まれなくても報告を投稿する。1 つは作業に戻し、1 つは軌道修正し、1 つは完了、1 つはあなたの対応待ち" width="900">
</div>

### クラウドに切り替えて、ノートパソコンを閉じる。

トグル 1 つで、スレッドが Mac から専用のクラウドマシンへ移ります。Mac の電源が切れていても作業は続きます。

<div align="center">
<img src="docs/images/cloud.svg" alt="トグルが This computer から Cloud に切り替わり、スレッドが移動し、Mac が閉じても作業が続く" width="900">
</div>

- **並列エージェント、マシンは別々。** リードエージェントが計画を立てて作業を分割します。ビルダーは並列でコードを書き、それぞれが専用の作業ツリー、ターミナル、プレビューを備えた自分のクラウドマシンで動くので、互いに衝突しません。
- **実際のブラウザでテスト。** 検証エージェントが動作中のアプリを開いて操作し、スクリーンショットと画面録画を残します。
- **成果を目で確かめられる。** スクリーンショット、画面録画、テスト結果が成果物に添えられます。完了したターンはそれぞれ専用のブランチに保存されるので、レビューも、方向修正も、ロールバックもできます。
- **失敗したチェックは自分で直す。** テストが失敗すると、チャットがそれを拾ってそのまま作業を続けます。
- **あなたのやり方を覚える。** 「npm ではなく pnpm を使う」といったことは、一度覚えればずっと保持されます。
- **席を離れても作業は続く。** タブを閉じても作業は進み、あとから再接続できます。
- **自分のサブスクリプションや API キーを持ち込める。** ChatGPT、Claude、Grok のサブスクリプション、または自分の API キーを、1 つのハーネスで使えます。知らないうちに有料の推論へフォールバックすることはありません。

### 足りない機能は、頼めばアプリが作ります。

デスクトップアプリのチャットで、変えたいことをエージェントに頼むだけです。フォークの更新もビルドも要りません。

<div align="center">
<img src="docs/images/looks.svg" alt="Super agent とスレッドが並ぶ ytimesy アプリ。要望を入力すると、アプリ全体がその見た目に変わる。巨大な惑星、漫画のページ、夏の夕暮れ、16 ビットの村、そして元の見た目へ" width="900">
</div>

- **Mod はアプリそのものを変えます。** 見た目、パネル、ボタン、新しいページまで。制限された環境で動き、宣言したものにしかアクセスできず、同じアカウントの Web 版でも使えます。
- **プラグインは新しい能力を加えます。** ファイルの読み取り、コマンドの実行、自分のツールの利用など。お使いのコンピューターの中だけにとどまり、許可するまで動きません。
- **いつでも元に戻せます。** どの変更も取り消せます。クラッシュした Mod は、最後に動いていたバージョンに戻ります。

## T3 Code や Orca との違い

[T3 Code](https://github.com/pingdotgg/t3code) と [Orca](https://github.com/stablyai/orca) は、ほかのエージェントを操作するためのコントロール画面です。Claude Code や Codex など、インストールしてサインイン済みのエージェント CLI を実行し、それらを 1 つのインターフェースにまとめます。一方、ytimesy はそれ自体がエージェントです。

- **独自のハーネス。** モデルをソフトウェアエンジニアに変えるループ、ツール、メモリ、チェックは、ytimesy 自身のものです。これらは ChatGPT や Grok のサブスクリプション、または自分の API キーで動きます。Claude のサブスクリプションは Claude Code または Claude Agent SDK 経由で動き、そこに ytimesy のツールが加わります。
- **頼むだけで新機能。** アプリの中で欲しいものを伝えると、パネル、ページ、コマンド、ツールを追加します。T3 Code ではエージェントが見た目を変えられますが、大きな変更には自分のフォークが必要です。Orca には、インストールするか自分で書くプラグインがあります。
- **クラウドマシンつき。** トグル 1 つで、スレッドを Mac から ytimesy が用意するマシンへ移せます。コンピューターの電源が切れていても動き続けます。T3 Code と Orca もノートパソコンの外でエージェントを動かせますが、自分で用意したマシンやクラウドアカウントを使います。

すでに使っているエージェントを 1 つのインターフェースにまとめたいなら、どちらも良い選択肢です。どちらにも、ytimesy にはまだない Windows、Linux 向けのアプリがあります。比較は 2026 年 12 月 27 日時点の各プロジェクトの README とドキュメントに基づきます。

## 仕組み

```mermaid
flowchart LR
  You(["あなた"]) --> UI["Web アプリ"]
  UI --> Edge["Cloudflare<br/>チャットごとに Durable Object を 1 つ"]
  Edge --> Models["あなたのモデル<br/>サブスクリプションまたは API キー"]
  Edge --> VMs["クラウドマシン<br/>エージェントごとに 1 台"]
  VMs --> Out["動くソフトウェア<br/>スクリーンショットと動画つき"]
  Edge --> DB[("Postgres")]
```

チャットは Durable Object が所有します。Durable Object は各ターンをモデルの 1 ステップずつ実行し、デプロイが入っても失敗せずに再開します。エージェントにはそれぞれ、プロジェクトの準備済みスナップショットからコピーした専用マシンが割り当てられます。シーケンス図とコードマップを含む全体像は **[docs/architecture.md](docs/architecture.md)** にあります。

## リポジトリ構成

| パス | 内容 |
|---|---|
| `src/` | Web アプリ（TanStack Start、React）とサーバー: ハーネスのループ、ツール、アダプター |
| `packages/ytimesy-cli` | `ytimesy` CLI。ローカルのエージェントセッションを ytimesy に移します |
| `packages/desktop` | デスクトップアプリ（現時点では macOS のみ）: Web アプリを専用ウィンドウで表示し、自分のコンピューター上で動くチャット、以前のセッションの再開、コンピューターとクラウド間のチャット移動に対応 |
| `src/local-sessions` | ローカルセッションのリーダー: Claude Code、Codex、Cursor、Gemini CLI、OpenCode、Pi、Grok |
| `supabase/migrations` | データベーススキーマ |
| `wrangler.*.jsonc`, `infra/` | Cloudflare Workers とデプロイの設定 |
| `benchmarks/`, `evals/` | ベンチマークと評価用のハーネス |
| `docs/` | アーキテクチャと設計のメモ |
| [`PLAN.md`](PLAN.md) | プロダクトのスコープ、スタック、モジュール境界 |

## はじめに

**使ってみる:** ホスト版はベータ期間中は無料で、**[ytimesy.com](https://ytimesy.com)** から利用できます。

**ローカルのセッションを移す:**

```sh
npx -y ytimesy@latest --help
```

[CLI の README](packages/ytimesy-cli/README.md) を参照してください。Node.js 22.13 以降が必要で、macOS、Linux、Windows で動作します。[デスクトップアプリ](packages/desktop/README.md) なら、コンピューター上のセッション一覧から、ターミナルなしで同じことができます。

**コードに手を入れる:**

```sh
git clone <this repository> ytimesy && cd ytimesy
corepack enable
pnpm install --frozen-lockfile
pnpm test        # vitest
pnpm lint        # biome
pnpm typecheck
```

> **セルフホストにはまだ対応していません。** アプリ全体を動かすには、Postgres データベース、Cloudflare Workers と Durable Objects、Freestyle のアカウント、GitHub App が必要です。設定項目は `.env.example` に一覧があります。開発サーバーは現在、メンテナーの開発環境につながる前提になっています。クローンしてすぐ動かせるようにすることはロードマップに入っており、協力を歓迎します（[CONTRIBUTING.md](CONTRIBUTING.md) を参照）。

## コミュニティ

質問、アイデア、作ったものの共有、セットアップの相談はこちらへ: **[ytimesy の Discord に参加する](https://discord.gg/8rhTdsrtGw)**。

バグを見つけたら [Issue を作成](../../issues) してください。セキュリティ上の問題を見つけた場合は、公開の場に投稿せず、[SECURITY.md](SECURITY.md) の手順に従ってください。

## コントリビューション

小さく、焦点を絞ったプルリクエストがいちばんレビューしやすいです。まず [CONTRIBUTING.md](CONTRIBUTING.md) と [PLAN.md](PLAN.md) を読み、大きな作業を始める前に Discord で一声かけてください。

## ライセンス

[MIT](LICENSE) © 2026 ytimesy

### 名称とロゴ

MIT ライセンスの対象はソースコードのみです。ytimesy の名称、ワードマーク、ロゴ、アプリアイコンは含まれません。フォークは歓迎します。公開する場合は、独自の名称、ロゴ、アイコンを使い、非公式であること、ytimesy と提携関係になく、ytimesy の承認を受けたものでもないことを明記してください。詳細と公式リンク: [TRADEMARK.md](TRADEMARK.md)（英語）。

## 利用状況とクラッシュレポート

デスクトップアプリは、問題の発見と修正に役立てるため、デフォルトで利用回数のカウントとクラッシュレポートを共有します。エラーレポートにはメッセージやファイルパスは含まれません。クラッシュレポートにはメモリスナップショットが含まれることがあり、そこにチャットの文章が入る可能性があります。**Settings > Privacy**（設定 > プライバシー）でいつでもオフにできます。EU、EEA、英国、スイス、トルコ、韓国、ケベック州では、自分でオンにするまでオフのままです。詳細: [docs/diagnostics.md](docs/diagnostics.md)。
