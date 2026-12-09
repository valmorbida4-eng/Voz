# Transcrever (fase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Aba Transcrever no Voz: fila de arquivos de áudio → `.txt`/`.srt` com o `whisper-cli` do whisper.cpp.

**Architecture:** Mesmo padrão do Higgs: o processo principal (`src/main.ts`) chama o `whisper-cli` por arquivo, lê o progresso da saída, grava os resultados e manda eventos ao renderizador. Lógica pura em `src/whisper.ts` (testável sem processo); processo e fila em `src/transcriber.ts`; tela em `index.html`/`renderer.ts`/`style.css`.

**Tech Stack:** Electron 45, TypeScript (src em `.ts`, testes e scripts em `.cts`), `node:test`, whisper.cpp (`whisper-cli`), `ffmpeg` opcional.

**Spec:** `docs/superpowers/specs/2026-12-08-transcrever-design.md`

## Global Constraints

- Sem dependência npm de produção nova e sem Python novo.
- Nunca sobrescrever: saída existente → `nome (2).txt`, `nome (3).txt`…; `.txt` e `.srt` do mesmo arquivo usam o mesmo número.
- Matar só o `whisper-cli`/`ffmpeg` desta transcrição, por PID, com `killChild` de `src/runner.ts`.
- Gerar e transcrever nunca rodam ao mesmo tempo; o botão do outro fica desabilitado com a razão.
- Entrada direta: `.wav .mp3 .flac .ogg`. Outros (`.m4a .mp4 .opus .webm .aac`) só com `ffmpeg` no PATH → WAV 16 kHz mono temporário; sem ffmpeg: "Formato não suportado sem o ffmpeg" e a fila segue.
- Padrões Windows: `C:\whisper\whisper.cpp\build-vk\bin\whisper-cli.exe` e `C:\models\whisper\ggml-large-v3-turbo.bin`; Linux: vazios.
- Idioma padrão `pt`; opção `auto`.
- Necessidade de memória do Whisper: 2 GB de VRAM (só aviso).
- Textos da interface em pt-BR; acessibilidade igual à aba Falar (abas `role="tablist"`, foco visível, alvos ≥ 24 px).
- `npm test` (inclui `npm run typecheck`) e `npm run smoke:ui` verdes ao fim de cada tarefa.

## Review Focus

1. Arquivo com espaços e acentos no caminho (ex.: `C:\Áudios\reunião 1.mp3`) → transcreve normalmente (args sem shell).
2. Cancelar no meio da fila → processo morto, arquivos já prontos mantidos, parcial do atual não fica como resultado.
3. `whisper-cli` sai com código ≠ 0 ou sem gerar `.txt` → erro daquele arquivo na lista e a fila segue.
4. Áudio que vira texto vazio (silêncio) → resultado "Sem fala detectada", sem erro.
5. Pasta de saída inexistente → criada antes de gravar.

---

### Task 1: Lógica pura do Whisper

**Files:**
- Create: `src/whisper.ts`
- Test: `tests/whisper.test.cts`

**Interfaces:**
- Produces:
  - `type WhisperLang = 'pt' | 'auto'`
  - `interface WhisperOpts { exe: string; model: string; input: string; outBase: string; lang: WhisperLang; srt: boolean }`
  - `buildWhisperArgs(o: WhisperOpts): string[]`
  - `parseProgress(line: string): number | null` (0–100)
  - `needsFfmpeg(file: string): boolean` / `isSupportedAudio(file: string): boolean`
  - `uniqueOutBase(dir: string, name: string, exists: (p: string) => boolean): string` — caminho sem extensão
  - `defaultWhisperPaths(platform: string): { exe: string; model: string }`

- [ ] **Step 1: Write the failing tests** em `tests/whisper.test.cts`:

```ts
assert.deepEqual(buildWhisperArgs({exe:'w', model:'m.bin', input:'a.wav', outBase:'o/a', lang:'pt', srt:true}),
  ['-m','m.bin','-f','a.wav','-l','pt','-otxt','-osrt','-of','o/a','-pp','-np']);
assert.ok(!buildWhisperArgs({...base, srt:false}).includes('-osrt'));
assert.equal(parseProgress('whisper_print_progress_callback: progress =  43%'), 43);
assert.equal(parseProgress('qualquer coisa'), null);
assert.equal(needsFfmpeg('x.M4A'), true); assert.equal(needsFfmpeg('x.mp3'), false);
assert.equal(isSupportedAudio('x.txt'), false);
const ex = new Set([path.join('d','r.txt')]);
assert.equal(uniqueOutBase('d','r', p => ex.has(p)), path.join('d','r (2)'));
// também conflito só no .srt conta
assert.deepEqual(defaultWhisperPaths('linux'), {exe:'', model:''});
```

- [ ] **Step 2:** `npm test` → FAIL (módulo inexistente).
- [ ] **Step 3: Implement** `src/whisper.ts`. `uniqueOutBase` testa `base.txt` e `base.srt`; `-np` evita poluir a saída; `-pp` imprime progresso.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(whisper): argumentos, progresso e nomes sem sobrescrever`

### Task 2: Configuração

**Files:**
- Modify: `src/config.ts` (campos e `PATH_FIELDS`), `src/index.html` (seção "Transcrição" nas Configurações), `src/renderer.ts` (ler/gravar os campos)
- Test: `tests/config.test.cts`

**Interfaces:**
- Consumes: `defaultWhisperPaths` (Task 1)
- Produces: `Config.whisperExe: string`, `Config.whisperModel: string`, `Config.whisperLang: WhisperLang`, `Config.whisperSrt: boolean`; ids de tela `cfg-whisper-exe`, `cfg-whisper-model`, botões `pick-whisper-exe`, `pick-whisper-model`

- [ ] **Step 1:** testes: `defaultConfig(...)` no win32 traz os padrões do Global Constraints; `loadConfig` com `whisperLang:'xx'` cai em `'pt'`; `whisperSrt` ausente → `true`; config antiga sem campos carrega sem erro.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** implementar; `whisperExe`/`whisperModel` entram em `PATH_FIELDS` (escolha por `choose-file`, kinds `exe` e `any`).
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(config): caminhos e opções do Whisper`

### Task 3: Transcritor (processo e fila)

**Files:**
- Create: `src/transcriber.ts`, `tests/fixtures/fake-whisper.cts`
- Modify: `src/main.ts` (IPC), `src/preload.ts` (canais)
- Test: `tests/transcriber.test.cts`

**Interfaces:**
- Consumes: Task 1, `killChild` (`src/runner.ts`), `Config` (Task 2)
- Produces:
  - `interface TranscribeItem { file: string }`
  - `interface TranscribeResult { file: string; txt?: string; srt?: string; text?: string; error?: string; empty?: boolean; elapsedSec: number }`
  - `interface TranscribeProgress { fileIndex: number; files: number; percent: number; elapsedSec: number; name: string }`
  - `class Transcriber { constructor(opts: { exe; model; lang; srt; outDir; ffmpeg?: string | null; spawn?: typeof spawn }); run(items: TranscribeItem[], onProgress: (p: TranscribeProgress) => void): Promise<TranscribeResult[]>; cancel(): Promise<void>; get busy(): boolean }`
  - IPC: `transcribe` (`{files: string[]}` → `TranscribeResult[]`), `transcribe-cancel`, `choose-audio` (diálogo, multi, filtros de áudio), `open-out-dir`; evento `transcribe-progress`.
  - `main.ts`: `transcribe` recusa com "Aguarde a geração terminar." se a geração estiver rodando; `generate` recusa com "Aguarde a transcrição terminar." no inverso.
- Fixture `fake-whisper.cts`: lê `-f`, `-of`, `-osrt`; imprime `progress = 50%`/`100%`; grava `<of>.txt` com `FAKE_WHISPER_TEXT` (padrão "Olá mundo."); env `FAKE_WHISPER_FAIL=1` sai com 3; `FAKE_WHISPER_MS` atrasa.

- [ ] **Step 1:** testes (spawn injetado roda a fixture com `process.execPath`):
  - gera `.txt` e `.srt`, devolve `text === 'Olá mundo.'` e chama `onProgress` com `percent` 50 e 100;
  - saída já existe → resultado em `r (2).txt`;
  - `FAKE_WHISPER_FAIL=1` → `error` preenchido e o próximo item processa;
  - texto vazio → `empty: true`, sem `error`;
  - `.m4a` com `ffmpeg: null` → `error` "Formato não suportado sem o ffmpeg";
  - `cancel()` durante `FAKE_WHISPER_MS=5000` → `run` resolve só com os prontos e `busy === false`;
  - caminho com espaço e acento funciona; `outDir` inexistente é criado.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** implementar. `ffmpeg` resolvido no PATH uma vez em `main.ts` (`where`/`which`); conversão: `ffmpeg -y -i <in> -ar 16000 -ac 1 <tmp>.wav` em `os.tmpdir()`, apagado ao fim.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(transcrever): fila com whisper-cli, cancelar e ffmpeg opcional`

### Task 4: Tela (abas, aba Transcrever e atalho)

**Files:**
- Modify: `src/index.html`, `src/renderer.ts`, `src/style.css`, `scripts/smoke.cts`

**Interfaces:**
- Consumes: IPC da Task 3, `Config` da Task 2
- Produces: abas `tab-falar`/`tab-transcrever` (`role="tab"`, painéis `panel-falar`/`panel-transcrever`); ids `audio-queue`, `open-audio`, `whisper-lang`, `whisper-srt`, `transcribe`, `transcribe-cancel`, `transcribe-progress`, `transcripts`; em cada resultado da aba Falar um botão "Transcrever este áudio".

- [ ] **Step 1:** smoke (escrever antes): abas trocam por clique e por setas ←/→; fila mostra itens com × removível; evento `transcribe-progress` simulado atualiza "arquivo 1 de 2 · 43%"; resultado mostra o texto, **Copiar** e **Abrir pasta**; `transcribe` desabilitado sem arquivos e com razão quando o motor não existe; atalho chama `transcribe` só com aquele WAV (fila intacta); sem rolagem horizontal em 600 px; temas claro e escuro.
- [ ] **Step 2:** `npm run smoke:ui` → FAIL.
- [ ] **Step 3:** implementar seguindo o desenho da spec; layout e classes reaproveitam os da aba Falar.
- [ ] **Step 4:** `npm test` e `npm run smoke:ui` → PASS.
- [ ] **Step 5: Commit** `feat(tela): aba Transcrever e atalho nos resultados`

### Task 5: Memória, disponibilidade e documentação

**Files:**
- Modify: `src/resources.ts` (necessidade `whisper: { vramGb: 2, ramGb: 1 }`), `src/main.ts` (estado "motor indisponível" se `whisperExe`/`whisperModel` não existem), `README.md`, `CHANGELOG.md` (seção `[Não lançado]`)
- Test: `tests/resources.test.cts`

- [ ] **Step 1:** teste: com 1 GB de VRAM livre a mensagem cita "Whisper precisa de cerca de 2 GB".
- [ ] **Step 2:** FAIL → implementar → PASS.
- [ ] **Step 3:** README: seção "Transcrever" (requisitos, compilar whisper.cpp com Vulkan, baixar `ggml-large-v3-turbo.bin`, formatos, ffmpeg).
- [ ] **Step 4: Commit** `feat(transcrever): aviso de memória, disponibilidade e documentação`

### Task 6: Verificação real (orquestrador)

- [ ] Compilar whisper.cpp com Vulkan em `C:\whisper\whisper.cpp\build-vk` e baixar o modelo em `C:\models\whisper\`.
- [ ] Transcrever um WAV gerado pelo Voz e uma gravação real em português; conferir texto, `.srt`, cancelar e o atalho.
