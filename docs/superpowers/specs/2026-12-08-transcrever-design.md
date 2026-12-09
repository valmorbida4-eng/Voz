# Transcrever (fala → texto) — fase 1: arquivos

Data: 2026-12-08 · Estado: proposto, aguardando aprovação

## Intenção

Hoje o Voz só faz texto → fala. O usuário quer também fala → texto, para
quatro usos: transcrever arquivos, conferir o áudio que o próprio Voz gerou,
ditar pelo microfone e conversar por voz com o modelo do launcher. Ficou
decidido fazer em fases, nesta ordem:

1. **Fase 1 (este documento):** transcrever arquivos, o que inclui conferir
   os WAVs gerados pelo Voz.
2. Fase 2: ditado pelo microfone, já com o `whisper-server` (modelo
   residente).
3. Fase 3: conversa por voz com o modelo do launcher.

A transcrição fica **no Voz, numa aba nova** (decisão do usuário), e não num
app separado.

## Objetivos

- Aba **Transcrever** ao lado da tela atual (que passa a se chamar **Falar**).
- Fila de arquivos de áudio → `.txt` e/ou `.srt` na pasta de saída, com o
  mesmo nome do arquivo de origem.
- Texto do resultado na tela, com **Copiar** e **Abrir pasta**.
- Progresso (arquivo F de G · % · tempo) e **Cancelar**, como na geração.
- Botão **Transcrever este áudio** em cada resultado da aba Falar: leva o WAV
  para a fila da aba Transcrever e começa.
- Idioma padrão português, com opção de detecção automática.

## Fora do escopo (fase 1)

- Microfone, gravação, ditado, `whisper-server`, conversa com o launcher
  (fases 2 e 3).
- Separar quem fala (diarização), tradução, edição do texto no app.
- Instalar o whisper.cpp ou baixar o modelo pelo próprio app (o usuário
  aponta os caminhos nas Configurações, como no Higgs).

## Anti-objetivos

- Nada de Python nem de pacote novo no venv (o Kokoro já mostrou que o pip
  pode quebrar o numpy dos outros motores).
- Não segurar VRAM fora da transcrição: o processo nasce e morre por arquivo.
- Não matar processos além do `whisper-cli` desta transcrição (só por PID).
- Não enviar áudio nem texto para fora da máquina.

## Abordagem escolhida

Consideradas:

1. **`whisper-cli` chamado por arquivo** — escolhida. Mesmo padrão do Higgs
   (`HiggsSynth` em `src/runner.ts`): spawn, progresso pelo stderr/stdout,
   cancelar com `killChild` por PID, saída em arquivo. Custo: recarrega o
   modelo a cada arquivo (~2–4 s), irrelevante numa fila.
2. `whisper-server` residente — fica para a fase 2 (microfone e conversa
   pedem resposta imediata). Segura ~2 GB de VRAM e exige porta e ciclo de
   vida.
3. `faster-whisper` no worker Python — descartada: CPU lenta e risco ao venv.

## Como funciona

- **Programa:** `whisper-cli` do whisper.cpp compilado para Vulkan
  (Windows: `C:\whisper\whisper.cpp\build-vk\bin\whisper-cli.exe`; Linux:
  campo vazio). Modelo padrão `ggml-large-v3-turbo.bin` (~1,6 GB) em
  `C:\models\whisper\`. Ambos configuráveis nas Configurações, seção nova
  **Transcrição**.
- **Chamada:** `whisper-cli -m <modelo> -f <arquivo> -l <pt|auto> -otxt
  [-osrt] -of <saída sem extensão> -pp` (`-pp` imprime o progresso). O
  texto lido para a tela vem do `.txt` gerado.
- **Formatos de entrada:** WAV, MP3, FLAC e OGG, que o `whisper-cli` lê
  direto. Outros formatos (M4A, MP4, OPUS…) são convertidos com `ffmpeg`
  para WAV 16 kHz mono num arquivo temporário **se o `ffmpeg` estiver no
  PATH**; sem ele, o arquivo fica com o aviso "Formato não suportado sem o
  ffmpeg" e a fila segue.
- **Disponibilidade:** a aba mostra o motor desabilitado com a razão quando
  o executável ou o modelo não existem (mesmo padrão dos motores de voz).
- **Memória:** a faixa de RAM/VRAM existente ganha a necessidade do Whisper
  (~2 GB de VRAM para o turbo). Só aviso; transcrever continua liberado.
- **Linha de comando:** sem mudanças nesta fase (`--engine`/`--model` seguem
  só para a fala).
- **Nunca sobrescrever (decisão do usuário):** se o `.txt`/`.srt` de saída
  já existe, grava `nome (2).txt`, `nome (3).txt`… O mesmo número vale para o
  par `.txt`/`.srt` de um arquivo.
- **Atalho "Transcrever este áudio" (decisão do usuário):** transcreve só
  aquele WAV e não mexe na fila da aba Transcrever.
- **Concorrência:** gerar e transcrever não rodam ao mesmo tempo; enquanto
  um roda, o botão do outro fica desabilitado com a razão.

## Tela

```
[Falar] [Transcrever]
1 Áudio        [Abrir arquivos]  fila: reuniao.m4a ×  saida-voz.wav ×
2 Opções       Idioma [Português ▾]   Saída [☑ .txt ☑ .srt]
3 Transcrever  [Transcrever] [Cancelar]   arquivo 1 de 2 · 43% · 0:52
4 Resultados   reuniao.txt — texto…  [Copiar] [Abrir pasta]
```

Mesmo visual, temas e regras de acessibilidade da aba Falar (abas com
`role="tablist"`, foco visível, alvos ≥ 24 px).

## Testes

- Unitários com um `whisper-cli` falso (como `tests/fixtures/fake-higgs.cts`):
  argumentos montados, leitura do progresso, cancelar, erro do programa,
  formato sem ffmpeg.
- Smoke: troca de abas, fila, progresso simulado, resultado na tela.
- Manual: um WAV gerado pelo Voz e uma gravação real em português.

## Deixado para quem constrói

- Nomes internos, divisão de arquivos e o formato exato da leitura do
  progresso (`-pp`) conforme a versão compilada do whisper.cpp.
- Compilar o whisper.cpp (Vulkan) e baixar o modelo nesta máquina para o
  teste manual.
