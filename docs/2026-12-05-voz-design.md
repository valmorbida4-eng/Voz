# Voz: app de texto para fala (Higgs TTS) ligado ao launcher

Data: 2026-12-05 · Substitui o desenho anterior (aba Voz dentro do launcher). O launcher não muda.

> **Atualização (0.2.0):** o controle do launcher descrito abaixo foi **removido**.
> A Voz não fala mais com a API de controle: não abre, não para nem consulta o
> launcher. O launcher abre a Voz com `--engine`/`--model` e a Voz mostra o aviso
> "Aberto pelo launcher: …". Ver `docs/2026-12-06-motores-design.md`.

## Por quê

O usuário escreve roteiros (`Roteiro_Audio_*.txt`, 3.600 a 5.000 caracteres) para ouvir como áudio. O Higgs divide a GPU de 8 GB com o llama-server; a Voz cuida de liberar a GPU pelo launcher, gerar e deixar o servidor como o usuário quiser.

## Objetivos

- App Electron separado em uma pasta do projeto (git próprio), que fala com o launcher pela API de controle, como o DepTriagem.
- Texto colado ou fila de `.txt` → um `.wav` por arquivo, mesmo nome, na pasta de saída; voz padrão, alternativa ou outro WAV.
- Progresso "arquivo N de M · trecho K de T · m:ss", RTF, Cancelar, player e "Salvar WAV…".
- Continuar de onde parou (cache de trechos).
- Controle do launcher: abrir se fechado, iniciar/parar servidor com escolha do modelo.

## Fluxo com o launcher

Antes de gerar (sempre):
1. `GET /v1/control/state`; se não responder, abre o launcher pelo executável configurado e espera a API (até 60 s).
2. Se o servidor principal estiver rodando, guarda o modelo ativo e chama `POST /v1/control/stop`.

Depois de gerar (escolha na tela, lembrada entre usos):
- Deixar parado.
- Religar o mesmo modelo (`POST /v1/control/start` com o modelo guardado).
- Carregar outro modelo (lista vinda do `state`) e deixar rodando.

Também na tela: botões manuais Iniciar e Parar servidor, com seletor de modelo, e o estado atual.

Erros: API desligada no launcher (card 08), token inválido ou start com falha mostram mensagem clara; a geração não começa se o stop falhar.

## Não objetivos

- Não expor temperatura (`--temperature` com ponto gera ruído no locale pt-BR).
- Não alterar o launcher nem sua API; não ligar a API de controle sozinho.
- Sem edição de áudio, sem outros motores de TTS.

## Anti-objetivos

- Nunca matar processos além do PID do `higgs_cli` desta geração; o servidor só é parado pela API.
- Não perder trechos prontos ao cancelar.

## Restrições

- Windows e Linux. Pacotes com electron-builder: instalador NSIS (Windows) e AppImage + .deb (Linux), gerados localmente (`npm run dist:win`, `npm run dist:linux`; o Linux pode sair por WSL ou por CI do GitHub Actions). `higgs_cli` sem shell, argumentos em array; cancelar mata a árvore do filho desta geração (no Windows `taskkill /PID <pid> /T /F`, nos demais `SIGTERM`).
- Caminhos por sistema: no Windows os padrões abaixo; no Linux os campos começam vazios (o usuário compila o HiggsTTS.cpp e aponta o `higgs_cli`), o launcher padrão é o AppImage escolhido pelo usuário e o token fica em `~/.config/llama-desktop-launcher/control-api-token.txt`.
- Padrões (Windows): exe `C:\higgs\HiggsTTS.cpp\build-vk\bin\higgs_cli.exe`, modelo `C:\models\HiggsTTS3\higgs-v3-tts-q8_0.gguf`, tokenizador `C:\models\HiggsTTS3\higgs_tts_v3_tokenizer.json`, vozes `C:\higgs\vozes\voz-padrao.wav` e `voz-alternativa.wav`; API `http://127.0.0.1:8787`; token lido de `%APPDATA%\llama-desktop-launcher\control-api-token.txt` (Windows) (ou colado), ou das variáveis `DEPTRIAGEM_LAUNCHER_TOKEN` (prioritária) e `DEVTOOLS_LAUNCHER_TOKEN`.
- Limite de 10.000 caracteres por texto; trechos de até ~25 palavras; 0,6 s de silêncio entre parágrafos.
- Testes com `node --test`; SemVer começando em 0.1.0. Sem commit até o usuário pedir.

## Abordagens

1. **App Electron separado + API de controle (escolhida pelo usuário):** o launcher fica intacto; a Voz reaproveita o padrão do DepTriagem.
2. Aba dentro do launcher: descartada pelo usuário.
3. Script de linha de comando: descartado; o usuário quer tela, player e fila.

## Desenho técnico

- `src/tts.ts`: funções puras (divisão em trechos, argumentos, leitura de `RTF:`/`Saved:`, junção de WAV, estimativa, chave de cache).
- `src/runner.ts`: fila com um processo por trecho, cache em `userData/tts-cache` (apaga > 7 dias), cancelar.
- `src/launcher.ts`: cliente da API (`state`, `start(model)`, `stop()`), `ensureRunning(exePath)` e `withGpuFree(job, after)` com a escolha de fim.
- `src/main.ts`, `preload.ts`, `index.html`, `renderer.ts`: tela única com Configurações recolhíveis (caminhos do Higgs, do launcher, API e token).

## Deixado ao construtor

Estilo visual, nomes internos, mensagens de erro, configuração exata do electron-builder.
