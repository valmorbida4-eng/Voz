# Conversa por voz — fase 3

Data: 2026-12-09 · Estado: proposto, aguardando aprovação

## Intenção

Conversar por voz com o modelo que o launcher já mantém rodando, **de mãos
livres**: falar e ouvir sem olhar a tela. Decisões do usuário:

- Uso **mãos livres**: o que importa é a velocidade; a resposta é falada.
- Voz das respostas: **Kokoro** (CPU, RTF ~0,7; não disputa a GPU com o modelo).
- Modelo: **endereço nas Configurações** (servidor compatível com OpenAI, ex.
  `http://127.0.0.1:8080/v1`); sem token e sem integração com o launcher.
- Turnos por **detecção de silêncio**: liga o modo conversa uma vez; ~1 s de
  silêncio envia; depois de responder, volta a ouvir sozinho.
- **Interromper**: falar enquanto o Voz responde para a resposta e volta a
  ouvir (recomendado usar fone).

## Objetivos

- Modo **Conversa** ligado por um botão na aba Transcrever e por um atalho
  global próprio (padrão `Ctrl+Alt+C`, configurável); funciona minimizado,
  com a janelinha flutuante do ditado mostrando "Ouvindo…", "Pensando…",
  "Falando…".
- Ciclo: ouvir → Whisper (`whisper-server` da fase 2) → modelo (streaming) →
  Kokoro **frase a frase** (a primeira frase começa a tocar antes da resposta
  terminar) → volta a ouvir.
- Encerrar: dizer "encerrar conversa", o atalho, o botão, ou 2 minutos sem
  fala.
- Histórico só da conversa em andamento (memória do app, não gravado em
  disco); a tela mostra as falas para quem quiser olhar.
- Respostas curtas por padrão (prompt de sistema editável nas Configurações:
  "Responda em português do Brasil, em no máximo 3 frases, sem markdown, sem
  listas.").

## Fora do escopo

- Ferramentas, busca, ações no computador; múltiplas conversas salvas.
- Escolher motor de voz além do Kokoro; clonar voz.
- Cancelamento de eco próprio (usa o `echoCancellation` do navegador).

## Anti-objetivos

- Não mandar áudio nem texto para fora da máquina: o endereço do modelo tem
  de ser `localhost`/`127.0.0.1`/`[::1]` (recusado caso contrário).
- Não carregar nem descarregar modelos do launcher; não iniciar nem parar o
  launcher.
- Não gravar a conversa em disco.
- Sem dependência npm nova e sem pacote Python novo.

## Abordagem

Uma só faz sentido: **encadear por frases com streaming**. Esperar a resposta
inteira antes de falar acrescentaria vários segundos por turno, contra o
objetivo de mãos livres. Usar o Higgs foi descartado pelo usuário (GPU).

## Como funciona

- **Detecção de fala (VAD):** no renderizador, energia RMS por janela de
  30 ms com limiar adaptativo ao ruído de fundo (calibrado nos primeiros
  500 ms). Começo de fala: ≥ 200 ms acima do limiar. Fim: 1 s abaixo
  (configurável 0,6–2 s). Trechos < 300 ms são ignorados (tosse, clique).
  `getUserMedia` com `echoCancellation`, `noiseSuppression` e
  `autoGainControl` ligados.
- **Transcrição:** WAV 16 kHz do trecho → `dictate-transcribe` (servidor da
  fase 2). Texto vazio → volta a ouvir sem chamar o modelo.
- **Modelo:** `POST <endereço>/chat/completions` com `stream: true`,
  `model` = escolhido na lista de `GET <endereço>/models` (Configurações),
  histórico da conversa e o prompt de sistema; `temperature` **não** é
  enviada (fica o padrão do servidor). Tempo-limite de 60 s sem dados.
- **Frases:** o texto em streaming é cortado em frases (`.`, `!`, `?`, `…`,
  quebra de linha; mínimo 20 caracteres, ou o resto no fim). Cada frase vai
  ao Kokoro pelo worker Python existente (motor carregado uma vez no início
  da conversa) e entra numa fila de reprodução; a reprodução começa assim
  que a primeira frase fica pronta.
- **Interromper:** com a reprodução tocando, o VAD continua ouvindo; fala
  detectada por ≥ 300 ms → para o áudio, cancela o streaming do modelo e as
  frases pendentes, e o novo trecho segue o ciclo normal. A parte da
  resposta já falada fica no histórico; o resto é descartado.
- **Comando de encerrar:** transcrição que, normalizada (minúsculas, sem
  acento e pontuação), é "encerrar conversa" encerra sem chamar o modelo.
- **Concorrência e GPU:** a conversa usa a `SessionLock` (não roda junto com
  gerar, transcrever arquivos ou ditar). O `whisper-server` fica aberto
  durante a conversa. Antes de começar, o aviso de memória considera Whisper
  (2 GB de VRAM, ou RAM no modo CPU) + Kokoro (1 GB de RAM); só aviso.
- **Erros:** modelo fora do ar ("O modelo não respondeu em <endereço>"),
  endereço não local (recusado ao salvar), Kokoro indisponível (a conversa
  não inicia, com a razão), microfone negado — mensagem na tela e na
  janelinha por 3 s; erro no meio da conversa volta a ouvir.

## Decisões da revisão (usuário)

- **Temporários:** WAVs temporários de captura e de síntese são permitidos,
  na pasta temporária do sistema, **apagados logo após** tocar/transcrever,
  sem cache (a síntese da conversa não usa o cache da aba Falar). "Não gravar
  em disco" vale para histórico e áudios guardados.
- **Fala durante "Pensando…" ou entre frases:** mesma regra da interrupção —
  cancela a resposta em andamento (streaming, frases pendentes) e a fala nova
  segue o ciclo. O VAD fica ativo o tempo todo da conversa.
- **Contexto cheio:** esquecer as falas mais antigas. Antes de cada pedido,
  o histórico é cortado para caber em um orçamento de caracteres (padrão
  12.000, ≈ 3 mil tokens; configurável), mantendo sempre o prompt de sistema
  e a fala atual. Se o servidor ainda recusar por contexto, corta metade e
  tenta uma vez.

## Tela

```
Aba Transcrever
  Conversa  [● Iniciar conversa]  Ouvindo… · Ctrl+Alt+C
     Você: qual a capital da Austrália?
     Voz:  É Camberra, não Sydney…            [Parar]
  Ditado …
  Arquivos …

Configurações › Conversa
  Endereço do modelo [http://127.0.0.1:8080/v1] [Testar]  Modelo [qwen4 ▾]
  Prompt de sistema [……………………]
  Silêncio para enviar [1,0 s]   Atalho [Ctrl+Alt+C]
```

## Testes

- Unitários: corte de frases (abreviações simples, números com ponto,
  resto no fim); VAD com amostras sintéticas (silêncio, fala, tosse curta,
  ruído); cliente de streaming contra servidor SSE falso (texto em partes,
  `[DONE]`, erro, tempo-limite, cancelamento); validação de endereço local;
  comando "encerrar conversa".
- Smoke: iniciar e encerrar a conversa com microfone e servidor simulados;
  estados Ouvindo/Pensando/Falando; interrupção para a reprodução.
- Manual: conversa real com o modelo do launcher, medir o tempo do fim da
  fala até o primeiro som; interromper com fone.

## Deixado para quem constrói

- Nomes, divisão de arquivos, detalhes do limiar adaptativo.
- Como tocar a fila de frases (Web Audio ou `<audio>` encadeado).
