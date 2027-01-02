<div align="center">

[English](README.md) · [日本語](README.ja.md) · **简体中文** · [한국어](README.ko.md) · [Português (Brasil)](README.pt-BR.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/mark-light.svg">
  <img src="public/brand/mark-dark.svg" alt="ytimesy" width="72">
</picture>

# ytimesy

### 一队编程智能体，就用你已付费的套餐。

<a href="https://ytimesy.com/download/mac"><picture><source media="(max-width: 640px)" srcset="docs/images/download-mac-small.svg"><img src="docs/images/download-mac.svg" alt="下载 macOS 应用"></picture></a> <a href="https://ytimesy.com/download/android"><picture><source media="(max-width: 640px)" srcset="docs/images/download-android-small.svg"><img src="docs/images/download-android.svg" alt="下载 Android 应用"></picture></a> <a href="https://ytimesy.com/download/ios"><picture><source media="(max-width: 640px)" srcset="docs/images/download-ios-small.svg"><img src="docs/images/download-ios.svg" alt="下载 iOS 应用"></picture></a>

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/8rhTdsrtGw)
[![Website](https://img.shields.io/badge/ytimesy.com-try%20it-black)](https://ytimesy.com)

[**官网**](https://ytimesy.com) · [**下载 Mac 版**](https://ytimesy.com/download/mac) · [**下载 Android 版**](https://ytimesy.com/download/android) · [**下载 iOS 版**](https://ytimesy.com/download/ios) · [**Discord**](https://discord.gg/8rhTdsrtGw) · [**架构**](docs/architecture.md) · [**参与贡献**](CONTRIBUTING.md)

**自有 harness，运行在你已有的 Claude、ChatGPT 或 Grok 套餐上。** 让一队智能体在你的 Mac 上或我们的云端机器上工作，两者都能从任意浏览器或你的 Android 手机控制。

每个项目都有一个 **Super agent**，负责拆分工作、跟进进展，需要你做决定时会来问你。

<img src="docs/images/hero.webp" alt="Super agent 启动三个线程，右侧显示它们正在工作。打开其中一个线程，可以看到命令、代码、差异和通过的测试。回到 Super agent，回答一个问题后，三个线程全部完成" width="900">

</div>

---

## 下载应用

[**下载 Mac 版**](https://ytimesy.com/download/mac)（适用于 Apple 芯片）· [Intel Mac](https://ytimesy.com/download) · [所有版本](https://github.com/y-times-y/ytimesy/releases)

打开 `.dmg`，把 ytimesy 拖到“应用程序”文件夹，打开后登录即可。应用会自动更新：新版本准备好后，右下角会出现提示，可以选择 **Restart to update**（重启以更新）或 **Remind me later**（稍后提醒）。

Android 用户请在手机上打开 [Android 下载链接](https://ytimesy.com/download/android)。iPhone 和 iPad 用户请打开 [iOS 下载链接](https://ytimesy.com/download/ios)，通过 Apple 的 TestFlight 安装。Windows 和 Linux 用户请使用[网页版](https://ytimesy.com)。

桌面应用为 ytimesy 增加的能力：

- **在自己电脑上运行的对话。** 它们使用你已登录的 Claude Code、ChatGPT 或 API 密钥，每个对话都有独立的 git worktree 和分支，工作目录始终保持干净。
- **接着之前的会话继续。** 把 Claude Code、Codex 和 Gemini 的会话导入为普通对话，和其他对话一样可以搜索、归档。
- **供智能体使用的内置浏览器。** 它会打开你的本地应用或文档页面，查看、点击、输入并截图，全程你都能看到。
- **记忆以普通文件的形式**保存在你的电脑上，图表和示意图等可视化内容直接绘制在对话里。
- **本机或云端，随你选择。** 想把对话迁到云端，跟智能体说一声就行：它先制定计划，你批准之后才会上传任何内容。ytimesy 也可以完全在云端使用，根本不需要 Mac：云端对话运行在云端机器上，随时可用，任意浏览器都能访问。
- **远程控制。** 应用运行时，你可以从任意浏览器（包括手机）打开 Mac 上的对话并发送消息。允许哪些操作，由你在那台 Mac 的应用里决定。

## 为什么选择 ytimesy

### 自有 harness，用你的订阅。

ytimesy 本身就是智能体，而不是别家智能体的操作界面。它运行在你已经付费的 ChatGPT 或 Grok 套餐，或者你自己的 API 密钥之上。Claude 套餐通过 Claude Code 运行，并额外接入 ytimesy 的工具。

<div align="center">
<img src="docs/images/harness.svg" alt="ChatGPT、Claude、Grok 套餐和 API 密钥接入 ytimesy harness，由它拆分工作、在浏览器中试用、修复未通过的检查并记住你的习惯" width="900">
</div>

**处理文件只用一个工具：bash。** 大多数编程智能体还会给模型 read、write 和 edit。我们把它们去掉了。在我们的测试中，四个模型只用 bash 就完成了同样的工作，输入 token 减少了 20% 到 38%。无论有没有这些文件工具，240 次运行全部通过。[查看测试](https://ytimesy.com/blog/bash-only)。

<div align="center">
<img src="docs/images/bash.svg" alt="每次运行的输入 token，带 read、write、edit 与只用 bash 的对比：GPT-6 Astra 24,091 与 14,899，GPT-6.3 Astra 18,360 与 12,368，Opus 5.5 25,674 与 20,398，Opus 5.6 21,064 与 16,945" width="900">
</div>

### 每个项目都有一个 Super agent

**Super agent** 负责协调项目里的所有对话。它会一直关注这些对话，让失败的重新开工，把跑偏的拉回正轨，需要你做决定时主动找你。你可以在它这一个对话里回复所有对话。

<div align="center">
<img src="docs/images/super-agent.svg" alt="Super agent 位于五个线程之上，主动发布进展：一个被重新派去工作，一个被拉回正轨，一个已完成，一个需要你处理" width="900">
</div>

### 切到云端，合上电脑。

一个开关就能把线程从你的 Mac 迁到它专属的云端机器。Mac 关机后，它照常工作。

<div align="center">
<img src="docs/images/cloud.svg" alt="开关从 This computer 切到 Cloud，线程迁移过去，Mac 合上，线程继续工作" width="900">
</div>

- **并行智能体，各用各的机器。** 主导智能体负责规划并拆分工作。多个构建智能体并行写代码，每个都在自己的云端机器上，拥有独立的工作树、终端和预览，互不干扰。
- **在真实浏览器中测试。** 验证智能体会打开运行中的应用，逐一点击操作，并留下截图和录屏。
- **成果看得见。** 截图、录屏和测试结果随工作成果一并交付；每个完成的轮次都会保存到独立的分支，方便你审查、调整方向或回滚。
- **自己修复未通过的检查。** 测试失败时，对话会接手处理并继续推进。
- **记住你的工作习惯。** “用 pnpm，不用 npm”这类约定，学一次就会一直记住。
- **你离开后照常工作。** 关掉标签页，工作仍在继续，之后再连回来即可。
- **自带订阅或 API 密钥。** 在同一套 harness（智能体运行框架）上使用你的 ChatGPT、Claude 或 Grok 订阅，或者你自己的 API 密钥。绝不会悄悄回退到付费推理。

### 缺什么功能？说一声，应用自己做出来。

在桌面应用的对话里，直接告诉你的智能体想改什么就行。不用维护 fork，也不用编译。

<div align="center">
<img src="docs/images/looks.svg" alt="ytimesy 应用界面，包含 Super agent 及其线程。输入一句要求，整个应用就变成那种外观：巨大的行星、漫画页面、夏日傍晚、16 位像素村庄，再回到经典外观" width="900">
</div>

- **Mod 改变应用本身：** 新外观、面板、按钮，甚至整个页面。它们在受限环境中运行，只能访问自己声明的内容，并随你的账号同步到网页版。
- **插件带来新能力：** 读取文件、运行命令、使用你自己的工具。它们只留在你的电脑上，未经你允许不会运行。
- **随时可以还原。** 任何改动都能撤销。崩溃的 Mod 会回到上一个正常的版本。

## ytimesy 与 T3 Code、Orca 的区别

[T3 Code](https://github.com/pingdotgg/t3code) 和 [Orca](https://github.com/stablyai/orca) 是其他智能体的控制界面：它们运行你已安装并登录的智能体 CLI（例如 Claude Code 和 Codex），并为这些工具提供统一的界面。ytimesy 则本身就是智能体。

- **自有 harness。** 把模型变成软件工程师的循环、工具、记忆和检查，都是 ytimesy 自己的。它们运行在你的 ChatGPT 或 Grok 订阅，或者你自己的 API 密钥之上。Claude 订阅则通过 Claude Code 或 Claude Agent SDK 运行，并额外接入 ytimesy 的工具。
- **说一声就有新功能。** 在应用里说出你想要的，它就会加上相应的面板、页面、命令或工具。在 T3 Code 中，智能体可以更换外观，更大的改动则需要运行你自己的 fork。Orca 提供插件，由你安装或编写。
- **自带云端机器。** 一个开关就能把线程从你的 Mac 移到 ytimesy 提供的机器上，电脑关机时照常工作。T3 Code 和 Orca 也能在笔记本之外运行智能体，但要用你自己配置的机器或云账号。

如果你想要的是给已经在用的智能体套上一个统一界面，这两个项目都是不错的选择，而且都有 ytimesy 目前还没有的 Windows 和 Linux 应用。以上比较依据各项目 2026 年 12 月 27 日的 README 和文档。

## 工作原理

```mermaid
flowchart LR
  You(["你"]) --> UI["Web 应用"]
  UI --> Edge["Cloudflare<br/>每个对话一个 Durable Object"]
  Edge --> Models["你的模型<br/>订阅或 API 密钥"]
  Edge --> VMs["云端机器<br/>每个智能体一台"]
  VMs --> Out["可运行的软件<br/>附带截图和视频"]
  Edge --> DB[("Postgres")]
```

每个对话由一个 Durable Object 负责，它按模型步骤逐步执行每个轮次，遇到部署时会恢复运行而不是失败。每个智能体都有自己的机器，从你项目预先准备好的快照复制而来。完整说明（包括时序图和代码地图）见 **[docs/architecture.md](docs/architecture.md)**。

## 仓库结构

| 路径 | 说明 |
|---|---|
| `src/` | Web 应用（TanStack Start、React）和服务端：harness 循环、工具、适配器 |
| `packages/ytimesy-cli` | `ytimesy` CLI，用于把本地的智能体会话迁移到 ytimesy |
| `packages/desktop` | 桌面应用（目前仅支持 macOS）：在独立窗口中运行 Web 应用，支持在本机运行对话、继续之前的会话，以及在本机和云端之间迁移对话 |
| `src/local-sessions` | 本地会话读取器：Claude Code、Codex、Cursor、Gemini CLI、OpenCode、Pi、Grok |
| `supabase/migrations` | 数据库 schema |
| `wrangler.*.jsonc`, `infra/` | Cloudflare Workers 与部署配置 |
| `benchmarks/`, `evals/` | 基准测试和评测用的 harness |
| `docs/` | 架构与设计笔记 |
| [`PLAN.md`](PLAN.md) | 产品范围、技术栈和模块边界 |

## 快速开始

**直接使用：** 托管版在测试期间免费，访问 **[ytimesy.com](https://ytimesy.com)** 即可。

**把本地会话迁移过来：**

```sh
npx -y ytimesy@latest --help
```

详见 [CLI README](packages/ytimesy-cli/README.md)。需要 Node.js 22.13 或更高版本，支持 macOS、Linux 和 Windows。[桌面应用](packages/desktop/README.md) 也能做同样的事：从你电脑上的会话列表中选择即可，无需终端。

**参与代码开发：**

```sh
git clone <this repository> ytimesy && cd ytimesy
corepack enable
pnpm install --frozen-lockfile
pnpm test        # vitest
pnpm lint        # biome
pnpm typecheck
```

> **暂不支持自托管。** 完整应用需要 Postgres 数据库、Cloudflare Workers 和 Durable Objects、Freestyle 账号以及 GitHub App；`.env.example` 列出了相关配置项。开发服务器目前绑定的是维护者的开发环境。让项目在全新克隆后即可运行已列入路线图，欢迎参与（见 [CONTRIBUTING.md](CONTRIBUTING.md)）。

## 社区

提问、分享想法、展示作品、寻求配置方面的帮助：**[加入 ytimesy 的 Discord](https://discord.gg/8rhTdsrtGw)**。

发现了 bug？[提交 issue](../../issues)。发现了安全问题？请按照 [SECURITY.md](SECURITY.md) 处理，不要公开发布。

## 参与贡献

小而聚焦的 pull request 最容易审查。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [PLAN.md](PLAN.md)，在动手做较大的改动之前，先到 Discord 上打个招呼。

## 许可证

[MIT](LICENSE) © 2026 ytimesy

### 名称与徽标

MIT 许可证仅适用于源代码，不包括 ytimesy 的名称、文字标识、徽标和应用图标。欢迎 fork：如果你公开发布自己的版本，请使用自己的名称、徽标和图标，并明确说明它是非官方项目，与 ytimesy 没有关联，也未获得其认可。详情和官方链接见 [TRADEMARK.md](TRADEMARK.md)（英文）。

## 使用数据与崩溃报告

桌面应用默认会共享使用次数统计和崩溃报告，帮助我们发现并修复问题。错误报告不包含消息内容和文件路径；崩溃报告可能包含内存快照，其中可能带有对话文本。你可以随时在 **Settings > Privacy**（设置 > 隐私）中关闭。在欧盟、欧洲经济区、英国、瑞士、土耳其、韩国和魁北克，该功能默认关闭，直到你手动开启。详情见 [docs/diagnostics.md](docs/diagnostics.md)。
