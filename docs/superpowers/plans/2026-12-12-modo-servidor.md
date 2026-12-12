# Modo servidor — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run servidor` sobe um servidor Node, sem Electron, que serve
a interface do Voz no navegador, protegida por token.

**Architecture:**
- Os handlers de `src/main.ts` que não dependem do Electron passam para
  `src/core.ts`, que recebe um `Host`:
  - `send(channel, payload)`;
  - `dataDir`;
  - escolha de arquivos;
  - abrir pasta.
- O Electron e o servidor implementam o `Host`.
- `src/server.ts` usa `node:http`:
  - `GET /` e os estáticos de `build/`;
  - `POST /api/<canal>` com corpo JSON, que responde `{ok,data}` ou
    `{ok:false,message}`;
  - `GET /api/events` (SSE) para os eventos.
- `src/web-bridge.ts` define `window.voz` no navegador com a mesma forma do
  `preload.ts`.

**Tech Stack:** Node 22 (`node:http`, `node:crypto`), TypeScript 7,
`node --test`.

**Spec:** `docs/superpowers/specs/2026-12-12-modo-servidor-design.md`.
Depende do plano `2026-12-12-assistente-instalacao.md` (Task 4, CLI) para o
Colab.

## Global Constraints
- Porta padrão 8790 e host padrão `127.0.0.1`. Só escuta fora do localhost
  com `--host` explícito.
- Token:
  - vem de `VOZ_TOKEN`; se não existir, do arquivo `<dataDir>/config/token`
    (32 bytes aleatórios, hex, permissão 0600);
  - `--novo-token` regenera;
  - comparação com `crypto.timingSafeEqual`.
- `?token=` vira cookie `voz_token` (HttpOnly, SameSite=Strict, Path=/) e um
  redirect 303 para `/`. Sem token válido, toda rota, estáticos inclusive,
  responde 401.
- Nunca registrar o token em log. A linha de início imprime o link uma vez.
- Só os canais da lista permitida do `preload.ts` são aceitos. A lista passa
  para `src/channels.ts` e as duas pontas a importam.
- No navegador, tirar ou trocar:
  - colar no app ativo, atalho global, ditado: botões escondidos;
  - escolher arquivo: vira `<input type=file>` com upload para
    `<dataDir>/uploads`;
  - abrir pasta e mostrar item: viram download.
- Mesmo padrão de commits e as mesmas regras de release do outro plano.

## Review Focus
- Token errado na URL: 401, e o cookie não é gravado.
- Upload de arquivo com `../` no nome ou maior que 50 MB: recusado com
  mensagem clara.
- Dois navegadores abertos ao mesmo tempo: os dois recebem o progresso pelo
  SSE, e um "Cancelar" cancela a geração atual.
- O servidor reinicia: o token do arquivo continua valendo e o cookie antigo
  segue funcionando.
- Colab sem GPU: os motores Python aparecem como CPU e o Higgs como
  indisponível, com a razão.

---

### Task 1: Extrair o núcleo (core.ts) e a lista de canais

**Files:**
- Create: `src/core.ts`, `src/channels.ts`.
- Modify: `src/main.ts`, `src/preload.ts`.
- Test: `tests/core.test.cts`, mais `npm run smoke:ui` sem regressão.

**Interfaces:**
- Produces:
  - `const CHANNELS: readonly string[]`
  - `interface Host { dataDir(): string; send(channel: string, payload: unknown): void; chooseFile(kind: string): Promise<string | null>; reveal(path: string): void; isServer: boolean }`
  - `function createCore(host: Host): { handlers: Record<string, (input: Input) => unknown>; dispose(): Promise<void> }`

- [ ] **Step 1: Write the failing test:** `createCore` com um `Host` falso;
  `handlers['state']({})` devolve um objeto com `engines` e `config`;
  `Object.keys(handlers)` é subconjunto de `CHANNELS`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement:**
  - Mover para `core.ts` tudo que não toca `BrowserWindow`, `dialog`,
    `shell`, `globalShortcut` ou `app`. Cada uso desses passa pelo `Host`.
  - `main.ts` fica com janela, atalhos, atualização e o `Host` do Electron.
  - Comportamento idêntico.
- [ ] **Step 4:** Run `npm test && npm run smoke:ui`; depois restaure as
  imagens do smoke. Expected: PASS.
- [ ] **Step 5:** Commit `refactor: núcleo do Voz independente do Electron`.

### Task 2: Servidor HTTP com token

**Files:**
- Create: `src/server.ts`, `src/token.ts`.
- Modify: `scripts/build.cts` (gera `build/server.js`), `package.json`
  (`"servidor": "npm run build && node build/server.js"`).
- Test: `tests/server.test.cts`, `tests/token.test.cts`.

**Interfaces:**
- Consumes: `createCore`, `CHANNELS`.
- Produces:
  - `function loadToken(env: NodeJS.ProcessEnv, file: string, renew: boolean): string`
  - `function parseServerArgs(argv: string[]): { port: number; host: string; renewToken: boolean; dataDir: string }`
    - `dataDir` padrão: `~/.voz`; com `--pasta`, a pasta indicada.
  - `async function startServer(opts): Promise<{ url: string; close(): Promise<void> }>`

- [ ] **Step 1: Write the failing tests:**
  - `loadToken({VOZ_TOKEN:'abc'}, f, false) === 'abc'`.
  - Sem a variável, cria um arquivo com 64 caracteres hex. A segunda chamada
    devolve o mesmo valor, e `renew=true` devolve outro.
  - No POSIX, o arquivo tem modo `0o600`.
  - Servidor numa porta efêmera:
    - `GET /` sem token → 401;
    - `GET /?token=errado` → 401 sem `set-cookie`;
    - `GET /?token=<certo>` → 303 com `set-cookie` contendo `HttpOnly` e
      `SameSite=Strict`;
    - com o cookie, `POST /api/state` → `{ok:true}`;
    - `POST /api/inexistente` → 404.
  - O SSE `/api/events` recebe um evento emitido por `host.send`.
  - `parseServerArgs([])` dá porta 8790 e host `127.0.0.1`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. A linha de início é
  `Voz no navegador: http://<host>:<porta>/?token=<token>`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(servidor): servidor HTTP com token`.

### Task 3: Ponte no navegador e uploads

**Files:**
- Create: `src/web-bridge.ts`.
- Modify: `src/index.html` (carrega a ponte só se `!window.voz`),
  `src/renderer.ts` (esconde o que for só do desktop quando
  `voz.isServer`), `src/server.ts` (`POST /api/upload`).
- Test: `tests/web-bridge.test.cts`, `tests/server.test.cts`.

**Interfaces:**
- Produces: `window.voz` com `invoke`, `onProgress`,
  `onTranscribeProgress`, `onWarning`, `onEngines`, `onResources`,
  `onUpdate`, `onArgs`, `onSetup` e `isServer: true`.
  - Os listeners do ditado e do atalho existem, mas não fazem nada.
  - Choose-file pede um `<input type=file>`, envia o arquivo por upload e
    devolve o caminho no servidor.

- [ ] **Step 1: Write the failing tests:**
  - Upload com nome `../x.wav` é gravado como `x.wav` dentro de `uploads`.
  - Upload de 51 MB → 413.
  - A ponte, com `fetch` falso, transforma `{ok:false,message:'m'}` numa
    rejeição com `Error('m')`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. O áudio gerado toca por
  `GET /api/file?path=…`, só para caminhos permitidos (`allowedPath`), e tem
  botão "Baixar".
- [ ] **Step 4:** Run `npm test`, then subir `npm run servidor` e abrir o link
  no navegador embutido. Gerar uma frase e ouvir o áudio. Expected: funciona.
- [ ] **Step 5:** Commit `feat(servidor): interface no navegador`.

### Task 4: Colab e README

**Files:**
- Create: `colab/Voz.ipynb`.
- Modify: `README.md` (seção "Modo servidor": VPS com proxy reverso ou
  túnel; Colab).

- [ ] **Step 1:** Notebook com quatro células:
  1. clonar o repositório e instalar o Node 22;
  2. `npm ci && npm run setup -- --motores kokoro --sim`;
  3. `npm run servidor &` mais o cloudflared
     (`cloudflared tunnel --url http://127.0.0.1:8790`), imprimindo o link
     do túnel com `?token=`;
  4. instruções para parar.
- [ ] **Step 2:** Validar o JSON do notebook com
  `node -e "JSON.parse(require('fs').readFileSync('colab/Voz.ipynb','utf8'))"`.
- [ ] **Step 3:** Commit `docs: modo servidor e notebook do Colab`.
