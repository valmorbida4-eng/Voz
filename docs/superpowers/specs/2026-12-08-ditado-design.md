# Ditado pelo microfone — fase 2

Data: 2026-12-08 · Estado: proposto, aguardando aprovação

## Intenção

Depois da transcrição de arquivos (fase 1, v0.3.0), o usuário quer **ditar**:
falar no microfone e receber o texto. Decisões do usuário:

- O texto vai **para os dois lugares**: dentro do Voz (aba Transcrever) e em
  **qualquer app**, colado onde está o cursor, por um atalho global.
- **Clicar para iniciar e clicar para parar** (sem "segurar para falar" nem
  texto ao vivo).
- Motor: **`whisper-server` carregado sob demanda** (opção 1).

A fase 3 (conversa por voz com o modelo do launcher) reaproveita o servidor
e a gravação desta fase.

## Objetivos

- Botão **Gravar / Parar** na aba Transcrever; o texto aparece num bloco
  "Ditado" com **Copiar** e **Enviar para Falar** (põe o texto na caixa da
  aba Falar).
- Atalho global (padrão `Ctrl+Alt+Espaço`, configurável) que inicia e para a
  gravação com o Voz aberto, mesmo minimizado; ao parar, o texto é colado no
  app em foco.
- Indicação de gravação visível: na janela (botão e selo do topo "Gravando
  0:07") e, com o Voz minimizado, uma janelinha flutuante sem foco no canto
  da tela ("● Gravando — Ctrl+Alt+Espaço para parar").
- Resposta rápida: com o servidor já carregado, frase curta volta em 1–3 s.

## Fora do escopo

- Texto ao vivo, segurar para falar, comandos de voz, pontuação por voz.
- Conversa com o launcher (fase 3).
- Funcionar com o Voz fechado (sem serviço em segundo plano nem bandeja).
- Escolher o dispositivo de microfone (usa o padrão do sistema) — pode vir
  depois.

## Anti-objetivos

- Não roubar o foco do app onde o texto será colado.
- Não perder o que o usuário tinha na área de transferência: restaurar após
  colar.
- Não segurar VRAM sem uso: o servidor fecha após 10 min ocioso e ao sair do
  Voz.
- Não abrir porta para a rede: servidor só em `127.0.0.1`, porta livre
  escolhida pelo Voz.
- Não gravar áudio em disco além do temporário da requisição (apagado logo
  após).
- Nada de Python nem dependência npm nova.

## Abordagem escolhida

1. **`whisper-server` sob demanda** — escolhida. Início no primeiro ditado
   (ou ao apertar Gravar, em paralelo com a fala), modelo fica na GPU,
   encerramento após 10 min sem uso, ao sair e por PID (`killChild`).
2. `whisper-cli` por ditado — descartada: recarrega o modelo a cada vez
   (~46 s para 15 s de áudio no teste da fase 1).

## Como funciona

- **Servidor:** `whisper-server -m <modelo> --host 127.0.0.1 --port <livre>
  -l <pt|auto> -bs 1` (busca simples, mais rápida para frases). Executável
  ao lado do `whisper-cli` (mesma pasta; campo próprio nas Configurações,
  padrão Windows `C:\whisper\whisper.cpp\build-vk\bin\Release\whisper-server.exe`).
  O Voz espera ficar pronto (requisição de saúde) com tempo-limite de 60 s.
  Requisição: `POST /inference` multipart com o WAV, `response_format=text`.
- **Gravação:** no renderizador, `getUserMedia({audio:true})` + Web Audio,
  reamostrado para 16 kHz mono PCM 16 bits; vira WAV e vai ao processo
  principal por IPC. Limite de 5 minutos por ditado (para sozinho e
  transcreve). Permissão de microfone liberada só para a própria janela do
  Voz (`setPermissionRequestHandler`). A CSP passa a permitir só o
  necessário (sem rede externa).
- **Atalho global:** `globalShortcut` do Electron; alterna gravar/parar. Se
  o atalho já estiver em uso por outro programa, aviso nas Configurações e o
  ditado continua pelo botão.
- **Colar em qualquer app:** grava a área de transferência atual, escreve o
  texto, envia `Ctrl+V` ao app em foco e restaura a área de transferência
  após ~500 ms.
  - Windows: PowerShell com `SendInput` via `Add-Type` (sem instalar nada),
    chamado por `execFile` sem shell.
  - Linux: `wtype` (Wayland) ou `xdotool` (X11) se existirem; sem eles, só
    copia e avisa "Texto copiado; cole com Ctrl+V".
- **Dentro do Voz:** se a janela do Voz está em foco quando o ditado termina,
  o texto vai para o bloco Ditado, sem colar.
- **Erros:** microfone negado/ausente, servidor que não sobe, resposta vazia
  ("Não ouvi nada") — mensagem clara no Voz e, minimizado, na janelinha
  flutuante por 3 s.
- **Concorrência:** ditado não roda junto com gerar ou transcrever arquivos
  (mesma trava `SessionLock` da fase 1).
- **Memória:** reutiliza o aviso de 2 GB de VRAM do Whisper.
- **Liberar a GPU (decisão do usuário):** antes de gerar (qualquer motor) ou
  transcrever arquivos, o Voz encerra o `whisper-server` se estiver aberto;
  o próximo ditado recarrega o modelo.
- **Onde colar falha (decisão do usuário):** apps elevados (administrador) no
  Windows, Wayland sem `wtype` etc. → o texto fica copiado e aparece "Texto
  copiado; cole com Ctrl+V". Não é preciso rodar o Voz como administrador.
- **GPU ou CPU (decisão do usuário):** nas Configurações › Transcrição,
  "Rodar o Whisper na" [GPU | CPU] (padrão GPU). Vale para o `whisper-cli`
  (fase 1) e o `whisper-server`: CPU acrescenta `-ng` (sem GPU). Na CPU o
  aviso de memória pede ~2 GB de RAM em vez de VRAM, e o servidor não
  precisa ser fechado antes de gerar ou transcrever. Trocar a opção reinicia
  o servidor se estiver aberto.
- **Velocidade (decisão do usuário):** 1–3 s é **meta**, não critério de
  aceitação (RX 6600, `large-v3-turbo`, frase ≤ 15 s, servidor carregado).
  O tempo é medido e informado; o modelo pode ser trocado nas Configurações.

## Tela

```
Aba Transcrever
  Ditado   [● Gravar]   0:07        (ao gravar: [■ Parar])
           "texto ditado…"   [Copiar] [Enviar para Falar]
  …(fila de arquivos da fase 1 segue abaixo)

Configurações › Transcrição
  Servidor do Whisper (whisper-server)  [Selecionar]
  Atalho do ditado  [Ctrl+Alt+Espaço]   ☑ Colar no app em uso
```

## Testes

- Unitários: montar argumentos do servidor; escolher porta livre; cliente
  `/inference` contra um servidor falso (fixture HTTP local); ociosidade
  encerra o processo; WAV 16 kHz gerado a partir de amostras; colagem com
  `execFile` injetado (Windows e Linux, e ausência de ferramenta).
- Smoke: botão Gravar/Parar com áudio simulado, texto no bloco Ditado,
  Enviar para Falar, atalho registrado.
- Manual: ditar uma frase no Voz; com o Voz minimizado, ditar no Bloco de
  notas pelo atalho e conferir que a área de transferência volta ao que era.

## Deixado para quem constrói

- Divisão de arquivos e nomes internos; formato exato da checagem de saúde
  conforme a versão do `whisper-server`.
- Como reamostrar para 16 kHz (AudioWorklet ou OfflineAudioContext).
