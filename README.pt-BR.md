<div align="center">

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [한국어](README.ko.md) · **Português (Brasil)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/mark-light.svg">
  <img src="public/brand/mark-dark.svg" alt="ytimesy" width="72">
</picture>

# ytimesy

### Uma equipe de agentes de programação no plano que você já paga.

<a href="https://ytimesy.com/download/mac"><picture><source media="(max-width: 640px)" srcset="docs/images/download-mac-small.svg"><img src="docs/images/download-mac.svg" alt="Baixar o app para macOS"></picture></a> <a href="https://ytimesy.com/download/android"><picture><source media="(max-width: 640px)" srcset="docs/images/download-android-small.svg"><img src="docs/images/download-android.svg" alt="Baixar o app para Android"></picture></a> <a href="https://ytimesy.com/download/ios"><picture><source media="(max-width: 640px)" srcset="docs/images/download-ios-small.svg"><img src="docs/images/download-ios.svg" alt="Baixar o app para iOS"></picture></a>

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/8rhTdsrtGw)
[![Website](https://img.shields.io/badge/ytimesy.com-try%20it-black)](https://ytimesy.com)

[**Site**](https://ytimesy.com) · [**Baixar para Mac**](https://ytimesy.com/download/mac) · [**Android**](https://ytimesy.com/download/android) · [**iOS**](https://ytimesy.com/download/ios) · [**Discord**](https://discord.gg/8rhTdsrtGw) · [**Arquitetura**](docs/architecture.md) · [**Como contribuir**](CONTRIBUTING.md)

**Nosso próprio harness, no plano do Claude, ChatGPT ou Grok que você já tem.** Rode uma equipe de agentes no seu Mac ou nas nossas máquinas na nuvem e controle os dois de qualquer navegador ou do seu celular Android.

Cada projeto ganha um **Super agent**, que divide o trabalho, acompanha cada parte e pergunta a você quando algo precisa de uma decisão.

<img src="docs/images/hero.webp" alt="O Super agent inicia três threads, que aparecem em andamento à direita. Uma thread é aberta com seus comandos, código, diff e testes aprovados. De volta ao Super agent, uma pergunta é respondida e as três terminam" width="900">

</div>

---

## Baixe os apps

[**Baixar para Mac**](https://ytimesy.com/download/mac) (Apple Silicon) · [Mac com Intel](https://ytimesy.com/download) · [Todas as versões](https://github.com/y-times-y/ytimesy/releases)

Abra o `.dmg`, arraste o ytimesy para a pasta Aplicativos, abra o app e faça login. O app se atualiza sozinho: quando uma nova versão está pronta, um aviso no canto inferior direito oferece **Restart to update** (reiniciar para atualizar) ou **Remind me later** (lembrar depois).

No Android, abra o [download para Android](https://ytimesy.com/download/android) no celular. No iPhone e no iPad, abra o [download para iOS](https://ytimesy.com/download/ios): a instalação é pelo TestFlight, o app da Apple para versões iniciais. No Windows e no Linux, use o [app web](https://ytimesy.com).

O que o app desktop acrescenta ao ytimesy:

- **Chats no seu próprio computador.** Eles rodam com os seus logins do Claude Code, do ChatGPT ou com a sua chave de API, cada um em seu próprio git worktree e em sua própria branch, para que a sua pasta de trabalho continue limpa.
- **Continue sessões anteriores.** Traga as suas sessões do Claude Code, do Codex e do Gemini como chats comuns, e pesquise e arquive como qualquer outro.
- **Um navegador integrado para o agente.** Ele abre o seu app local ou uma página de documentação, olha, clica, digita e tira capturas de tela enquanto você acompanha.
- **Memória em arquivos simples** no seu computador, e elementos visuais (gráficos e diagramas) desenhados no próprio chat.
- **Seu computador ou a nuvem.** Para mover um chat para a nuvem, basta pedir ao agente: ele monta um plano, você aprova, e só então algo é enviado. O ytimesy também funciona inteiramente na nuvem, sem Mac nenhum: os chats na nuvem rodam em máquinas na nuvem a qualquer hora, de qualquer navegador.
- **Controle remoto.** Com o app aberto, acesse os chats do seu Mac em qualquer navegador, inclusive no celular, e envie mensagens por lá. Você escolhe o que é permitido no app desse Mac.

## Por que o ytimesy

### Nosso próprio harness. A sua assinatura.

O ytimesy é o agente, não uma janela para o agente de outra empresa. Ele roda com o plano do ChatGPT ou do Grok que você já paga, ou com as suas próprias chaves de API. Um plano do Claude roda pelo Claude Code, com as ferramentas do ytimesy adicionadas.

<div align="center">
<img src="docs/images/harness.svg" alt="Planos do ChatGPT, do Claude e do Grok e chaves de API alimentam o harness do ytimesy, que divide o trabalho, testa em um navegador, corrige verificações que falham e lembra como você trabalha" width="900">
</div>

**Uma ferramenta para arquivos: bash.** A maioria dos agentes de programação também dá ao modelo read, write e edit. Nós as removemos. No nosso teste, quatro modelos fizeram o mesmo trabalho só com bash e leram de 20 a 38% menos tokens de entrada. As 240 execuções passaram, com e sem as ferramentas de arquivo. [Veja o teste](https://ytimesy.com/blog/bash-only).

<div align="center">
<img src="docs/images/bash.svg" alt="Tokens de entrada por execução com read, write e edit e só com bash: GPT-6 Astra 24.091 e 14.899, GPT-6.3 Astra 18.360 e 12.368, Opus 5.5 25.674 e 20.398, Opus 5.6 21.064 e 16.945" width="900">
</div>

### Cada projeto ganha um Super agent

O **Super agent** coordena todos os chats de um projeto. Ele acompanha cada um, põe de volta para trabalhar o que falhou, corrige o rumo do que se desviou e avisa você primeiro quando algo precisa de uma decisão. Você pode responder a todos os chats a partir do dele.

<div align="center">
<img src="docs/images/super-agent.svg" alt="O Super agent acima de cinco threads, postando novidades sem ninguém pedir: uma voltou ao trabalho, uma teve o rumo corrigido, uma terminou e uma precisa de você" width="900">
</div>

### Mude para a nuvem. Feche o notebook.

Um único toggle move uma thread do seu Mac para a própria máquina dela na nuvem. Ela continua trabalhando com o Mac desligado.

<div align="center">
<img src="docs/images/cloud.svg" alt="O toggle muda de This computer para Cloud, a thread se move, o Mac fecha e a thread continua trabalhando" width="900">
</div>

- **Agentes em paralelo, máquinas separadas.** Um agente líder planeja e divide o trabalho. Os builders escrevem código em paralelo, cada um em sua própria máquina na nuvem, com sua própria working tree, terminal e preview, então nunca colidem.
- **Testado em um navegador de verdade.** Agentes verificadores abrem o app em execução, navegam por ele clicando e registram capturas de tela e uma gravação de tela.
- **Mostra o que fez.** Capturas de tela, uma gravação de tela e resultados de testes acompanham o trabalho, e cada turno concluído é salvo em sua própria branch para que você possa revisar, redirecionar ou reverter.
- **Corrige as próprias verificações que falham.** Quando um teste falha, o chat assume o problema e segue em frente.
- **Lembra como você trabalha.** "Use pnpm, não npm" é aprendido uma vez e não se perde.
- **Continua trabalhando quando você sai.** Feche a aba; o trabalho continua e você se reconecta depois.
- **Traga a sua própria assinatura ou chave de API.** Use a sua assinatura do ChatGPT, do Claude ou do Grok, ou as suas próprias chaves de API, em um único harness. Nada recorre silenciosamente a inferência paga.

### Falta alguma coisa? Peça, e o app cria.

No app desktop, é só pedir ao seu agente a mudança que você quer, direto no chat. Não há fork para manter atualizado nem nada para compilar.

<div align="center">
<img src="docs/images/looks.svg" alt="O app do ytimesy com o Super agent e suas threads. Um pedido é digitado e o app inteiro muda para aquele visual: planetas gigantes, uma página de mangá, uma tarde de verão, uma vila em 16 bits, e de volta ao clássico" width="900">
</div>

- **Mods mudam o app:** um visual novo, um painel, um botão ou uma página inteira. Eles rodam isolados, só acessam o que declaram e acompanham a sua conta na web.
- **Plugins dão novas capacidades:** ler arquivos, executar comandos, usar as suas próprias ferramentas. Eles ficam no seu computador, e nenhum roda até você permitir.
- **Nada é definitivo.** Desfaça qualquer mudança. Um mod que falha volta para a última versão que funcionava.

## Como o ytimesy difere do T3 Code e do Orca

O [T3 Code](https://github.com/pingdotgg/t3code) e o [Orca](https://github.com/stablyai/orca) são superfícies de controle para outros agentes: eles executam as CLIs de agentes que você já instalou e nas quais já fez login, como o Claude Code e o Codex, e dão a elas uma interface única. O ytimesy é o agente.

- **Harness próprio.** O loop, as ferramentas, a memória e as verificações que transformam um modelo em um engenheiro de software são do próprio ytimesy. Eles rodam com a sua assinatura do ChatGPT ou do Grok, ou com as suas próprias chaves de API. Uma assinatura do Claude roda pelo Claude Code ou pelo Claude Agent SDK, com as ferramentas do ytimesy adicionadas.
- **Recursos novos é só pedir.** Diga no app o que você quer, e ele adiciona o painel, a página, o comando ou a ferramenta. No T3 Code, um agente pode mudar o visual do app, e mudanças maiores exigem rodar o seu próprio fork. O Orca tem plugins que você instala ou escreve.
- **Máquinas na nuvem incluídas.** Um toggle leva uma thread do seu Mac para uma máquina fornecida pelo ytimesy, e ela continua trabalhando com o seu computador desligado. O T3 Code e o Orca também rodam agentes fora do seu notebook, em máquinas ou contas de nuvem que você configura.

Se você quer uma interface única sobre agentes que já usa, os dois são boas escolhas, e ambos têm apps para Windows e Linux, que o ytimesy ainda não tem. Comparação feita a partir do README e da documentação de cada projeto em 27 de dezembro de 2026.

## Como funciona

```mermaid
flowchart LR
  You(["Você"]) --> UI["App web"]
  UI --> Edge["Cloudflare<br/>um Durable Object por chat"]
  Edge --> Models["Seu modelo<br/>assinatura ou chave de API"]
  Edge --> VMs["Máquinas na nuvem<br/>uma por agente"]
  VMs --> Out["Software funcionando<br/>com capturas de tela e vídeo"]
  Edge --> DB[("Postgres")]
```

Cada chat pertence a um Durable Object, que executa cada turno um passo do modelo por vez e retoma depois de um deploy em vez de falhar. Cada agente recebe a sua própria máquina, copiada do snapshot preparado do seu projeto. O panorama completo, com diagramas de sequência e um mapa do código, está em **[docs/architecture.md](docs/architecture.md)**.

## Estrutura do repositório

| Caminho | O que é |
|---|---|
| `src/` | O app web (TanStack Start, React) e o servidor: loop do harness, ferramentas, adaptadores |
| `packages/ytimesy-cli` | A CLI `ytimesy`, que leva as suas sessões locais de agentes para o ytimesy |
| `packages/desktop` | O app desktop (por enquanto, macOS): o app web em janela própria, com chats que rodam no seu computador, continuação das suas sessões anteriores e chats que se movem entre o seu computador e a nuvem |
| `src/local-sessions` | Leitores de sessões locais: Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Pi, Grok |
| `supabase/migrations` | Esquema do banco de dados |
| `wrangler.*.jsonc`, `infra/` | Configuração do Cloudflare Workers e de deploy |
| `benchmarks/`, `evals/` | Harnesses de benchmark e de avaliação |
| `docs/` | Notas de arquitetura e de design |
| [`PLAN.md`](PLAN.md) | Escopo do produto, stack e limites entre módulos |

## Primeiros passos

**Para usar:** o produto hospedado é gratuito durante o beta em **[ytimesy.com](https://ytimesy.com)**.

**Para levar uma sessão local para ele:**

```sh
npx -y ytimesy@latest --help
```

Veja o [README da CLI](packages/ytimesy-cli/README.md). Requer Node.js 22.13 ou mais recente e funciona em macOS, Linux e Windows. O [app desktop](packages/desktop/README.md) faz o mesmo a partir de uma lista das sessões no seu computador, sem terminal.

**Para trabalhar no código:**

```sh
git clone <this repository> ytimesy && cd ytimesy
corepack enable
pnpm install --frozen-lockfile
pnpm test        # vitest
pnpm lint        # biome
pnpm typecheck
```

> **Self-hosting ainda não é suportado.** O app completo precisa de um banco de dados Postgres, Cloudflare Workers e Durable Objects, uma conta na Freestyle e um GitHub App; o `.env.example` lista as configurações. O servidor de desenvolvimento está, por enquanto, ligado ao ambiente de desenvolvimento dos mantenedores. Torná-lo executável a partir de um clone novo está no roadmap, e ajuda é bem-vinda (veja [CONTRIBUTING.md](CONTRIBUTING.md)).

## Comunidade

Dúvidas, ideias, mostrar o que você fez e ajuda com a configuração: **[entre no Discord do ytimesy](https://discord.gg/8rhTdsrtGw)**.

Encontrou um bug? [Abra uma issue](../../issues). Encontrou um problema de segurança? Siga o [SECURITY.md](SECURITY.md) e não publique abertamente.

## Como contribuir

Pull requests pequenos e focados são os mais fáceis de revisar. Leia primeiro o [CONTRIBUTING.md](CONTRIBUTING.md) e o [PLAN.md](PLAN.md), e dê um oi no Discord antes de começar qualquer coisa grande.

## Licença

[MIT](LICENSE) © 2026 ytimesy

### Nome e logotipo

A licença MIT cobre apenas o código-fonte, não o nome ytimesy, a marca nominativa, os logotipos nem os ícones do app. Forks são bem-vindos: se você publicar um, use nome, logotipo e ícones próprios e deixe claro que ele não é oficial, nem afiliado ao ytimesy ou endossado por ele. Detalhes e nossos links oficiais: [TRADEMARK.md](TRADEMARK.md) (em inglês).

## Uso e relatórios de falhas

O app desktop compartilha contagens de uso e relatórios de falhas por padrão, para nos ajudar a encontrar e corrigir problemas. Os relatórios de erro não incluem mensagens nem caminhos de arquivo; um relatório de falha pode incluir um snapshot de memória, que pode conter texto de chats. Desative quando quiser em **Settings > Privacy** (Configurações > Privacidade). Na UE, no EEE, no Reino Unido, na Suíça, na Turquia, na Coreia do Sul e no Quebec, isso fica desativado até você ativar. Detalhes: [docs/diagnostics.md](docs/diagnostics.md).
