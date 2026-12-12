# Assistente de instalação dos motores — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Janela "Preparar motores" que mostra o estado de cada motor e
instala os motores Python (uv, venv, pacotes e pesos), sempre com
confirmação antes de cada download. Inclui um modo CLI sem janela.

**Architecture:**
- A lógica pura fica em `src/setup/`:
  - `catalog.ts`: o que cada motor precisa;
  - `plan.ts`: lista de downloads com tamanhos;
  - `uv.ts`: baixar e usar o uv;
  - `installer.ts`: orquestra com callbacks de progresso, log e confirmação.
- O `main.ts` só liga o installer ao IPC. O CLI (`build/setup-cli.js`) usa o
  mesmo installer, com confirmação no terminal ou `--sim`.

**Tech Stack:** Electron 45, TypeScript 7, `node --test` (arquivos
`tests/*.test.cts`), uv (astral-sh/uv), venv Python 3.11.

**Spec:** `docs/superpowers/specs/2026-12-12-assistente-instalacao-design.md`

## Global Constraints
- Nenhum download sem confirmação explícita, com nome, origem e tamanho
  (bytes ou "tamanho desconhecido").
- O venv do assistente fica em `path.join(userData, 'python-env')`.
- O assistente nunca apaga nem sobrescreve um Python que o usuário
  configurou. `config.python` só muda depois que o teste do motor passar.
- Nunca passar `--temperature` ao higgs. Nenhum caminho pessoal no código: os
  padrões ficam em `defaultPaths`.
- Interface em pt-BR, frases curtas. O smoke continua exigindo que a tela
  caiba em 960x1000 sem rolagem: o assistente é um `<dialog>`, não soma
  altura à página.
- Commits com e-mail `279383975+valmorbida4-eng@users.noreply.github.com` e
  trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sem
  release até o usuário pedir.

## Review Focus
- O download é cancelado no meio. O arquivo parcial (`.part`) é apagado e o
  motor volta a "faltando", sem travar a janela.
- Sem internet ou com proxy: a mensagem mostra a URL e o erro, e "Tentar de
  novo" funciona.
- O pip troca a versão do numpy (por exemplo, kokoro depois de chatterbox): o
  aviso aparece com as versões antes e depois, e a instalação não é dada
  como sucesso silenciosamente.
- Caminho do userData com espaços e acentos (`OneDrive\App e Projetos`): o
  uv, o pip e o worker funcionam.
- O usuário já tem `C:\tts-teste\venv` funcionando: o assistente mostra
  esses motores como prontos e não oferece trocar o Python.

---

### Task 1: Catálogo dos motores e plano de downloads

**Files:**
- Create: `src/setup/catalog.ts`
- Create: `src/setup/plan.ts`
- Test: `tests/setup-plan.test.cts`

**Interfaces:**
- Produces:
  - `type PyEngine = 'chatterbox' | 'qwen' | 'kokoro'`
  - `interface EngineRecipe { id: PyEngine; pip: string[]; pipArgs: string[]; hfRepo: string; approxBytes: number }`
  - `const RECIPES: Record<PyEngine, EngineRecipe>`:
    - chatterbox: pip `['chatterbox-tts']`, hfRepo `ResembleAI/chatterbox`;
    - qwen: pip `['qwen-tts']`, hfRepo `Qwen/Qwen3-TTS-12Hz-0.6B-Base`;
    - kokoro: pip `['kokoro', 'espeakng-loader']`, pipArgs
      `['--only-binary', 'spacy,thinc']`, hfRepo `hexgrad/Kokoro-82M`.
  - `interface DownloadItem { kind: 'uv' | 'python' | 'pip' | 'weights'; name: string; origin: string; bytes: number | null }`
  - `function buildPlan(engines: PyEngine[], have: { uv: boolean; venv: boolean; weights: Partial<Record<PyEngine, boolean>> }, sizes: { uv: number | null; weights: Partial<Record<PyEngine, number | null>> }): DownloadItem[]`
    - Ordem: uv, python, pip (um item por motor, com `bytes = approxBytes`),
      weights.
    - Pula o que `have` diz que já existe.

- [ ] **Step 1: Write the failing tests** in `tests/setup-plan.test.cts`:
  - `buildPlan(['kokoro'], {uv:false, venv:false, weights:{}}, {uv:20e6, weights:{kokoro:330e6}})`
    retorna kinds `['uv','python','pip','weights']`. O item uv tem `origin`
    começando com `https://github.com/astral-sh/uv/releases/`, e o weights
    tem `origin === 'https://huggingface.co/hexgrad/Kokoro-82M'` e
    `bytes === 330e6`.
  - Com `{uv:true, venv:true, weights:{kokoro:true}}`, retorna só o item pip.
  - Tamanho desconhecido continua sendo `null`, nunca 0.
  - Dois motores (`['chatterbox','qwen']`) geram um item pip por motor.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL (módulo inexistente).
- [ ] **Step 3:** Implement `catalog.ts` and `plan.ts` with the signatures
  above. Os `approxBytes` são estimativas fixas, comentadas, e incluem o
  torch.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(setup): catálogo e plano de downloads dos motores`.

### Task 2: uv, venv e instalação com progresso

**Files:**
- Create: `src/setup/uv.ts`
- Create: `src/setup/installer.ts`
- Test: `tests/setup-installer.test.cts`

**Interfaces:**
- Consumes: `RECIPES`, `buildPlan`, `DownloadItem` (Task 1); o `Runner` de
  `src/runner.ts` (execução de processo com stdout e stderr por linha).
- Produces:
  - `function uvAssetUrl(platform: NodeJS.Platform, arch: string): string`
    - win32 x64: `uv-x86_64-pc-windows-msvc.zip`;
    - linux x64: `uv-x86_64-unknown-linux-gnu.tar.gz`;
    - linux arm64: `uv-aarch64-unknown-linux-gnu.tar.gz`;
    - todos de `https://github.com/astral-sh/uv/releases/latest/download/`.
  - `async function downloadFile(url: string, dest: string, onBytes: (done: number, total: number | null) => void, signal: AbortSignal): Promise<void>`
    - Grava em `dest + '.part'` e renomeia no fim; apaga o `.part` se der erro
      ou for cancelado.
  - `interface InstallHooks { confirm(item: DownloadItem): Promise<boolean>; log(line: string): void; progress(p: { step: string; done: number; total: number | null }): void; signal: AbortSignal }`
  - `async function installEngines(engines: PyEngine[], root: string, hooks: InstallHooks, deps?: { run: Runner; download: typeof downloadFile }): Promise<{ python: string; numpyChanged: { before: string; after: string } | null; tested: Record<PyEngine, boolean> }>`
    - Para cada item do plano, `confirm` vem antes do download. Recusar
      encerra a instalação com o erro "Instalação cancelada.", sem efeitos
      parciais além do que já foi concluído.
    - Comandos:
      - `uv venv --python 3.11 <root>/python-env`;
      - `uv pip install --python <venvPython> <pipArgs> <pip>`;
      - antes e depois de cada motor:
        `<venvPython> -c "import numpy;print(numpy.__version__)"`, que
        preenche `numpyChanged`;
      - pesos:
        `<venvPython> -c "from huggingface_hub import snapshot_download as s; s('<repo>')"`;
      - teste: worker `voz_worker.py` com `load` e `say` de uma frase curta,
        no `PyWorker` existente.
  - `async function hfRepoBytes(repo: string): Promise<number | null>`: soma de
    `siblings[].size` de `https://huggingface.co/api/models/<repo>?blobs=true`;
    `null` se falhar.

- [ ] **Step 1: Write the failing tests** com `run` e `download` falsos:
  - Quando `confirm` devolve false no item pip, `installEngines` rejeita com
    "Instalação cancelada." e nenhum comando `uv pip install` foi chamado.
  - Ordem dos comandos para `['kokoro']`: download do uv, `uv venv`, numpy
    antes, `uv pip install … --only-binary spacy,thinc kokoro
    espeakng-loader`, numpy depois, snapshot_download, teste.
  - numpy `1.26.4` antes e `2.1.0` depois dá
    `numpyChanged = {before:'1.26.4', after:'2.1.0'}`.
  - Root com espaços e acentos (`C:\\x\\App e Projetos\\é`): os argumentos
    chegam como itens separados do array, sem aspas manuais.
  - `downloadFile` cancelado por `AbortSignal` não deixa `.part`; testar com
    um servidor `node:http` local que envia devagar.
  - `uvAssetUrl('linux','arm64')` termina com
    `uv-aarch64-unknown-linux-gnu.tar.gz`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Extraia o zip do uv no Windows com
  `System32\tar.exe -xf` e o tar.gz no Linux com `tar -xzf`, como já faz o
  `commonvoice.ts`. O uv fica em `<root>/uv/`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(setup): uv, venv e instalação dos motores com confirmação`.

### Task 3: Janela "Preparar motores" e IPC

**Files:**
- Modify:
  - `src/main.ts` (handlers);
  - `src/preload.ts` (canais e `onSetup`);
  - `src/index.html` (`<dialog id="setup-dialog">` e botão
    "Instalar motores…" nas Configurações);
  - `src/renderer.ts`;
  - `src/style.css`;
  - `src/config.ts` (campo `setupSeen: boolean`, padrão `false`).
- Modify: `scripts/smoke.cts`.
- Test: `tests/config.test.cts`.

**Interfaces:**
- Consumes: `installEngines`, `buildPlan`, `hfRepoBytes`, `engineInfos()`
  (já existe no `main.ts`).
- Produces: canais IPC
  - `setup-state` → `{ engines: EngineInfo[]; venv: string | null }`;
  - `setup-plan` `{engines}` → `DownloadItem[]`;
  - `setup-confirm` `{id, ok}`;
  - `setup-install` `{engines}` → resultado de `installEngines`;
  - `setup-cancel`;
  - `setup-higgs-help` → `{ steps: string[]; links: string[] }`.
- Evento `setup` (progresso, log e pedido de confirmação com `id`).

- [ ] **Step 1: Write the failing test:** `config.test.cts` confirma que uma
  config antiga sem `setupSeen` carrega com `setupSeen === false`, e que
  `setupSeen: true` é preservado.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement:**
  - O diálogo abre sozinho se `!config.setupSeen` e não houver motor
    disponível. Fechar o diálogo grava `setupSeen: true`.
  - Cada linha de motor mostra caixa de marcar, estado e razão.
  - A lista de downloads mostra nome, origem e tamanho (formatado em MB/GB ou
    "tamanho desconhecido"). Cada item tem "Baixar" e "Pular", e um botão
    "Baixar todos" confirma os restantes de uma vez, na mesma tela.
  - Barra de progresso, log em `<pre>` rolável com no máximo 500 linhas,
    "Cancelar" e "Tentar de novo".
  - Se `numpyChanged`, mostra um aviso com as versões.
  - Só troca `config.python` para o venv se algum motor passou no teste e o
    Python atual não tinha esse motor. Depois roda o `ensureProbe()` de novo.
  - Higgs: o diálogo mostra os passos e os links. Não há download: o
    repositório do HiggsTTS.cpp não é público.
- [ ] **Step 4: Smoke:**
  - `scripts/smoke.cts` abre o diálogo pelo botão e confere que ele lista os
    4 motores e fecha.
  - A tela principal continua em 960x1000 sem rolagem.
  - Run `npm test && npm run smoke:ui`; depois restaure as imagens com
    `git checkout -- docs/tela-0.2.0.png docs/tela-0.2.0-claro.png`.
  - Expected: PASS.
- [ ] **Step 5:** Commit `feat(setup): janela Preparar motores`.

### Task 4: Modo sem janela (CLI) e README

**Files:**
- Create: `src/setup-cli.ts` (gera `build/setup-cli.js` pelo
  `scripts/build.cts`).
- Modify: `scripts/build.cts`, `package.json` (script
  `"setup": "npm run build && node build/setup-cli.js"`), `README.md`.
- Test: `tests/setup-cli.test.cts`.

**Interfaces:**
- Consumes: `installEngines`.
- Produces:
  - `function parseSetupArgs(argv: string[]): { engines: PyEngine[]; yes: boolean; root: string }`
    - Uso: `node build/setup-cli.js --motores kokoro,qwen [--sim] [--pasta <dir>]`.
    - `--pasta` tem como padrão `~/.voz`; o servidor usa a mesma pasta.
    - Sem `--sim`, cada item pergunta `Baixar <nome> de <origem> (<tamanho>)? [s/N]`.
    - Sai com código 0 se todos os motores passarem no teste; senão, com 1.

- [ ] **Step 1: Write the failing tests** for `parseSetupArgs`:
  - motor desconhecido lança "Motor desconhecido: x";
  - `--sim` dá `yes: true`;
  - sem `--motores` lança "Informe --motores".
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Atualize o README:
  - seção "Instalar os motores", com o assistente e o CLI;
  - na seção Transcrever, tire os passos de compilar o whisper.cpp (ele já
    vem no instalador desde a v0.4.2) e deixe-os só como alternativa para o
    Linux.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(setup): modo sem janela e README`.

### Task 5: Verificação manual

- [ ] Num perfil de teste (userData no scratchpad), abrir o app, instalar o
  Kokoro pelo assistente, confirmar cada download e gerar uma frase com ele.
- [ ] Cancelar uma instalação no meio. Conferir que não sobra `.part` e que
  "Tentar de novo" conclui a instalação.
