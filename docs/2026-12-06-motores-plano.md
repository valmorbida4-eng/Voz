# Voz 0.2.0 — Vários motores: plano

> Execução por modelos via opencode (OpenRouter), revisão final independente. Spec: `docs/2026-12-06-motores-design.md`.

## Restrições globais

- Versão 0.2.0 em package.json, package-lock.json e VERSION; CHANGELOG atualizado. Sem commit/release.
- Sem shell; caminhos só por diálogo; cancelar com `killChild` (árvore do PID do filho).
- `npm test` e `npm run smoke:ui` passam no fim de cada tarefa. Textos em pt-BR.

## Review Focus

- Python ausente ou pacote não instalado: motor desabilitado com razão, sem travar a tela.
- Worker morre no meio (erro do PyTorch): o trecho falha com a mensagem do stderr, a fila segue para o próximo arquivo, nada fica pendurado.
- Voz extra sem `.txt`: Qwen usa `x_vector_only_mode`.
- Religar serviços: só os que o Voz parou, cada um com o modelo que tinha; falha ao religar um não impede os outros.
- Cache: mesmo texto e voz em motores diferentes não colidem.

---

### Task 1 — Worker Python e motores (Qwen 4)

Files: `python/voz_worker.py`, `src/engines.ts`, `src/py_worker.ts`, `tests/engines.test.js`, `tests/py_worker.test.js`, `tests/fixtures/fake-worker.js`; `package.json` `extraResources` com `python/`.

Interfaces:
- Protocolo (uma linha JSON por mensagem): `{"cmd":"probe"}` → `{"ok":true,"engines":{"chatterbox":bool,"qwen":bool,"kokoro":bool}}`; `{"cmd":"load","engine":E}` → `{"ok":true}`; `{"cmd":"say","text":T,"ref":W|null,"ref_text":S|null,"out":P}` → `{"ok":true,"audio_sec":n,"elapsed_sec":n}`; erro → `{"ok":false,"error":msg}`. Logs só em stderr.
- `engines.ts`: `type EngineId`, `ENGINES: Record<EngineId,{label; resource:'gpu'|'cpu'; clones:boolean; ownVoice:boolean; stopRoles:Role[]}>`, `type Role='chat'|'reviewer'|'decider'`, `listVoices(dir, fsApi?)` → `{id,label,wav,refText|null}[]` (padrão, alternativa, extras/ref-cv-*.wav com .txt), `defaultPython(platform)`.
- `py_worker.ts`: `class PyWorker { constructor({python, script, spawn?, idleMs=600000}); probe(); load(engine); say(req); kill(); }` — um comando por vez, timeout ocioso mata o processo, saída inesperada rejeita o pedido pendente com o fim do stderr.
- Testes com `fake-worker.js` (node no lugar do python); `voz_worker.py` testado à parte só com `probe` se o venv existir (pular caso contrário).

### Task 2 — Serviços do launcher (Ergo)

Files: `src/launcher.ts`, `tests/launcher.test.js`.

- `LauncherState` passa a ter `services: Record<Role,{running:boolean; model:string|null}>` (mantém `running`/`model` do chat por compatibilidade); `start(model, role='chat')`, `stop(role='chat')`.
- `withServicesFree(client, roles: Role[], job, after)`: para os papéis da lista que estão rodando (guarda o modelo), roda o job, religa cada um com seu modelo (para `chat`, aplica `after`); erro ao religar um não impede os outros e é devolvido agregado. `withGpuFree` vira atalho com `['chat']`.
- Testes: só os papéis rodando são parados; religa com os modelos certos; stop falho → job não roda; cancelar → religa mesmo assim.

### Task 3 — Runner com motores (DeepSeek v4.1)

Files: `src/runner.ts`, `src/tts.ts` (cacheKey), `tests/runner.test.js`. Depende da Task 1.

- `interface Synth { say(text, ref: string|null, refText: string|null, out: string): Promise<{rtf:number|null}>; cancel(): void }`; `HiggsSynth` (código atual) e `PySynth(worker, engine)`.
- `Runner` recebe `synth` em vez de caminhos do Higgs; `cacheKey(text, ref, model, engine)`.
- Testes: cache separado por motor; PySynth com fake-worker gera WAV; erro do worker falha o job e segue a fila.

### Task 4 — Tela, configurações e versão (DeepSeek v4.1)

Files: `src/main.ts`, `src/config.ts`, `src/preload.ts`, `src/renderer.ts`, `src/index.html`, `src/style.css`, `scripts/smoke.cjs`, `README.md`, `SECURITY.md`, `CHANGELOG.md`, `VERSION`, `package.json`, `package-lock.json`. Depende das Tasks 1–3.

- Config: `python` (diálogo), `engine` (padrão chatterbox se o probe confirmar, senão higgs), `stopRoles` por motor (padrões do spec).
- Tela: seletor Motor (indisponíveis desabilitados com razão), vozes conforme o motor (Chatterbox: + "Voz própria do modelo"), estimativa usando o RTF típico do motor (Higgs 1,1–2; Chatterbox 5–7,5; Qwen 7–11), três serviços com estado e Iniciar/Parar, caixas "Parar antes de gerar" por motor nas Configurações.
- Smoke: seletor de motor e caixas presentes, sem erros de console.
