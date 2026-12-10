# Navegador de vozes do Common Voice — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nomes legíveis nas vozes extras e um navegador dentro do Voz para adicionar vozes do Common Voice local.

**Architecture:** Main extrai o tar.gz uma vez para `userData/commonvoice`, indexa `train.tsv` por pessoa e serve índice/trechos por IPC. O renderer decodifica mp3 com Web Audio, junta trechos em WAV mono 24 kHz e pede ao main para gravar em `extras/`.

**Tech Stack:** Electron 45, TypeScript, `node --test` (`tests/*.test.cts`), Web Audio.

**Spec:** `docs/superpowers/specs/2026-12-09-navegador-vozes-design.md`

## Global Constraints
- Sem dependências novas; sem ffmpeg; nada baixado da internet.
- Todo canal IPC novo na allowlist de `src/preload.ts` e coberto no `scripts/smoke.cts`.
- Main valida nomes: só grava/apaga `extras/ref-cv-<id>.{wav,txt,json}` com `<id>` em `[a-z0-9-]{1,64}`; padrão/alternativa nunca são apagadas.
- Textos de interface em pt-BR. Sem caminhos pessoais no repositório (padrões ficam em `defaultPaths`).
- Versão: MINOR (0.5.0) em VERSION, package.json, lock, README, CHANGELOG — só ao publicar, se o usuário pedir.

## Review Focus
- TSV com aspas/tabs na frase, `gender`/`accents`/`age` vazios → pessoa listada como "Pessoa · sem sotaque".
- Arquivo ausente ou corrompido → mensagem clara e link para Configurações, sem travar a aba.
- Mp3 que falha no `decodeAudioData` → pula o trecho; se nenhum sobrar, erro "não foi possível decodificar".
- Rótulo repetido → número sequencial ("Mulher · carioca 2").
- `.json` inválido em extras → volta ao rótulo pelo nome do arquivo.

---

### Task 1: Rótulos das vozes extras (b)

**Files:** Modify `src/engines.ts` (`listVoices`); Test `tests/engines.test.cts`

**Interfaces:** Produces `Voice` com `label` vindo de `extras/ref-cv-<stem>.json` (`{label: string}`) quando válido; nova `voiceLabel(meta: {gender?: string; accent?: string}, taken: string[]): string`.

- [ ] Testes: `.json` com label → usa label; `.json` inválido → nome do arquivo; `voiceLabel({gender:'female_feminine',accent:'carioca'},[])` = `'Mulher · carioca'`; com `['Mulher · carioca']` → `'Mulher · carioca 2'`; sem dados → `'Pessoa · sem sotaque'`; `male_masculine` → `Homem`.
- [ ] Rodar `npm test` → falha; implementar; `npm test` → passa.
- [ ] Gerar `.json` para as 5 vozes atuais via script one-off fora do repo (rótulos: Mulher · carioca, Homem · nordestino, Mulher · paulista, Homem · paulistano, Homem · sul).
- [ ] Commit.

### Task 2: Índice do Common Voice (main)

**Files:** Create `src/commonvoice.ts`; Modify `src/config.ts` (`commonVoiceArchive: string`), `src/tts.ts` (`defaultPaths` win32: `C:\higgs\vozes\1784654835483-pt-BR.tar.gz`); Test `tests/commonvoice.test.cts` + fixture `tests/fixtures/cv-train.tsv`.

**Interfaces:**
- `parseTrainTsv(text: string): CvSpeaker[]` onde `CvSpeaker = {id: string /* 12 primeiros hex do client_id */, gender: string, accent: string, age: string, clips: {path: string, sentence: string}[]}`; ordenado por nº de trechos desc.
- `ensureExtracted(archive: string, cacheDir: string, run: Runner): Promise<string>` → pasta com `train.tsv` e `clips/`; reextrai só se `archive` mtime/size mudou (marca em `cacheDir/.origem.json`).

- [ ] Testes de `parseTrainTsv` (cabeçalho por nome de coluna, campos vazios, agrupamento, ordenação) e de `ensureExtracted` com `run` falso (não reextrai quando a marca bate).
- [ ] Implementar (tar: `System32\tar.exe -xzf` no Windows, `tar -xzf` no Linux); `npm test` passa; commit.

### Task 3: IPC do navegador

**Files:** Modify `src/main.ts`, `src/preload.ts`; Test `tests/main.test.cts` (funções puras extraídas).

**Interfaces (canais):**
- `cv-index` → `{ok:true, speakers: CvSpeaker[]} | {ok:false, error: string}`
- `cv-clip` `(speakerId, path)` → `ArrayBuffer` do mp3 (só caminhos presentes no índice).
- `cv-add-voice` `({speakerId, wav: ArrayBuffer, text: string, label: string})` → `Voice`
- `cv-rename-voice` `(voiceId, label)`, `cv-remove-voice` `(voiceId)` → `Voice[]`
- Função pura `extraFiles(dir: string, voiceId: string): {wav,txt,json} | null` (rejeita ids fora do padrão e não-extras).

- [ ] Testes de `extraFiles` (ids `padrao`, `../x`, `extra:ref-cv-ok-1`); implementar; allowlist; `npm test` passa; commit.

### Task 4: Decodificar e juntar trechos (renderer)

**Files:** Create `src/cvaudio.ts` (puro, importado pelo renderer); Test `tests/cvaudio.test.cts`.

**Interfaces:**
- `pickClips(clipsWithDuration: {path:string; seconds:number}[], target=10, max=4): string[]` — mais longos primeiro até ≥ target.
- `joinPcm(chunks: Float32Array[], rate=24000, gapSeconds=0.3): Float32Array`
- `encodeWav16(pcm: Float32Array, rate: number): ArrayBuffer` (reaproveitar `src/wav16.ts` se servir).
- No renderer: `decodeToMono24k(buf: ArrayBuffer): Promise<Float32Array>` com `decodeAudioData` + `OfflineAudioContext(1, n, 24000)`.

- [ ] Testes de `pickClips`, `joinPcm` (comprimento com pausas), `encodeWav16` (cabeçalho RIFF, 24000 Hz, mono, 16 bits).
- [ ] Implementar; `npm test` passa; commit.

### Task 5: Tela "Mais vozes…"

**Files:** Modify `src/index.html` (`<dialog id="cv-browser">`), `src/renderer.ts`, `src/style.css`; Modify `scripts/smoke.cts`.

- [ ] Botão "Mais vozes…" junto ao seletor de voz; abre o diálogo e chama `cv-index` (estado "Preparando o arquivo…" na primeira vez).
- [ ] Filtros sexo/sotaque/idade (`<select>` com valores do índice); linha: rótulo sugerido, nº de trechos, ▶ (toca 1º trecho), Adicionar.
- [ ] Adicionar: busca trechos (`cv-clip`), decodifica, `pickClips`, `joinPcm`, `encodeWav16`, `cv-add-voice`; atualiza a lista de vozes e seleciona a nova.
- [ ] Nas vozes extras: renomear (✎) e remover (lixeira com confirmação).
- [ ] Campo `commonVoiceArchive` em Configurações com "Selecionar".
- [ ] Smoke: diálogo abre, canais respondem (`cv-index` com fixture), erro de arquivo ausente mostra mensagem.
- [ ] `npm test` e `npm run smoke:ui` passam; checagem manual: adicionar uma voz e gerar áudio com Chatterbox; commit.
