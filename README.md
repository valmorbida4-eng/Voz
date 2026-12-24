<img src="src/assets/logo.svg" width="72" height="72" alt="Logo do Voz">

# Voz

**Voz** é um aplicativo gratuito e de código aberto que transforma texto em fala
e fala em texto no seu próprio computador, no Windows e no Linux. Gera áudio em
WAV com voz de referência, transcreve gravações (inclusive áudios do WhatsApp) e
dita pelo microfone, sem enviar seus textos e áudios para a nuvem.

**Voz** is a free, open-source desktop app for local text-to-speech (TTS) and
speech-to-text (STT) on Windows and Linux. It generates WAV audio from a
reference voice, transcribes recordings with Whisper (including WhatsApp voice
messages) and supports microphone dictation, without sending your text or audio
to the cloud. The interface and the documentation are in Brazilian Portuguese.

**[Baixar a versão mais recente / Download the latest release](https://github.com/valmorbida4-eng/Voz/releases/latest)**

https://github.com/user-attachments/assets/7e37d510-d7ac-40a8-9e87-c451bd988bd3

[Video with English subtitles](https://github.com/valmorbida4-eng/Voz/releases/download/videos-ajuda-0.8.0/voz-v0.8.0-sub-EN-github-10mb.mp4)

Motores:

- **Higgs** ([HiggsTTS.cpp](https://github.com/valmorbida4-eng/HiggsTTS.cpp),
  `higgs_cli`) — rápido na GPU;
- **Chatterbox**, **Qwen3-TTS 0.6B Base** e **Kokoro**, que rodam em Python na
  CPU por um worker local (`python/voz_worker.py`);
- **Whisper** ([whisper.cpp](https://github.com/ggml-org/whisper.cpp),
  `whisper-cli` e `whisper-server`) — transcreve áudio para texto e **dita pelo
  microfone** (aba **Transcrever**), na GPU ou na CPU.

Usa **Electron 45**, HTML, CSS e TypeScript puro; o pacote não declara
dependências npm de produção.

## Requisitos

- **Higgs:** HiggsTTS.cpp compilado (`higgs_cli`), modelo `.gguf`,
  tokenizador `.json` e um WAV de voz de referência.
- **Motores locais (Chatterbox/Qwen/Kokoro):** um Python com os pacotes
  instalados. A Voz sonda os pacotes (`importlib`) e desabilita o motor que
  não existir, mostrando a razão. Você não precisa montar o Python à mão: o
  assistente da Voz cria um ambiente próprio e instala tudo (veja
  [Instalar os motores](#instalar-os-motores)). Se preferir o seu Python, no
  Windows o padrão é `C:\tts-teste\venv\Scripts\python.exe` e no Linux o
  campo começa vazio. Para o Kokoro nesse caso:
  `pip install --only-binary spacy,thinc kokoro espeakng-loader`
  (o `espeakng-loader` traz o espeak-ng usado no português; confira depois se
  o pip não trocou a versão do numpy dos outros motores).
- **Windows:** os caminhos padrão do Higgs apontam para
  `C:\higgs\HiggsTTS.cpp\build-vk\bin\higgs_cli.exe`,
  `C:\models\HiggsTTS3\higgs-v3-tts-q8_0.gguf`,
  `C:\models\HiggsTTS3\higgs_tts_v3_tokenizer.json` e as vozes em
  `C:\higgs\vozes`. Tudo pode ser ajustado nas Configurações.
- **Linux:** compile o HiggsTTS.cpp e aponte o `higgs_cli`, o modelo e o
  tokenizador nas Configurações (os campos começam vazios).
- **Whisper (Transcrever):** o instalador do Windows já traz o `whisper-cli`, o
  `whisper-server` e o modelo; não há nada para baixar. No Linux é preciso
  compilar o whisper.cpp; veja [Transcrever](#transcrever-fala--texto).

## Instalar e usar

| Sistema | Pacote | Arquitetura |
| --- | --- | --- |
| Windows | `Voz-Setup-0.8.0-win-x64.exe` | x64 |
| Linux | AppImage, DEB ou RPM | x64 e ARM64 |

No Windows, abra o instalador e use o menu Iniciar ou o atalho. No Linux,
use o menu da distribuição após instalar DEB/RPM ou execute o AppImage.
Os pacotes acompanham um arquivo de SHA-256. Os instaladores são
distribuídos sem assinatura digital.

Na tela:

- **Texto:** cole o roteiro (até 10.000 caracteres) ou use
  **Abrir textos…** para montar uma fila de `.txt`; cada arquivo gera um
  WAV com o mesmo nome na pasta de saída.
- **Motores:** caixas de marcar para Chatterbox, Higgs, Qwen3-TTS 0.6B Base
  e Kokoro. Motores indisponíveis ficam desabilitados com a razão. Vários
  marcados geram **em sequência** — motor por motor, arquivo por arquivo,
  trecho por trecho, nunca dois ao mesmo tempo; a parte de um motor Python é
  descarregada antes do próximo. Com mais de um motor a saída é
  `<nome>-<motor>.wav`; com um, `<nome>.wav`.
- **Voz de referência:** conforme o motor — padrão, alternativa, extras
  `extras/ref-cv-*.wav` (transcrição no `.txt` de mesmo nome), "Voz própria
  do modelo" (Chatterbox) ou outro WAV. O Qwen usa o `.txt` como `ref_text`.
- **Mais vozes…:** abre o arquivo do Common Voice indicado nas Configurações
  (`.tar.gz`), filtra pessoas por sexo, sotaque e idade, toca uma amostra e
  adiciona a voz em `extras/` (cerca de 10 s, decodificada no próprio Voz).
  As gravações **não vêm com o Voz**; baixe-as da Mozilla:
  1. Abra
     [Common Voice Scripted Speech – Brazilian Portuguese](https://mozilladatacollective.com/datasets/cmruxo9ew00d3md07veethj6k)
     no Mozilla Data Collective (cerca de 120 MB, licença CC0) e clique em
     **Baixar**; o site pode pedir uma conta gratuita. Ao baixar, você
     concorda em não tentar identificar quem gravou.
  2. Guarde o `.tar.gz` **sem descompactar** e indique-o em Configurações →
     "Arquivo do Common Voice". O botão "Abrir a página de download" e o
     aviso de "Mais vozes…" levam à mesma página.
  3. O corpus completo em português (`cv-corpus-<versão>-pt.tar.gz`, cerca
     de 5 GB, na [lista de conjuntos](https://commonvoice.mozilla.org/pt/datasets))
     também serve: dele o Voz extrai só o `train.tsv` e os trechos listados
     ali (cerca de 620 MiB).
  Vozes extras podem ser renomeadas (✎) e removidas (🗑).
- **Memória:** a seção Voz traz a linha "Memória: RAM livre X de Y GB; VRAM
  livre X de Y GB". Ao marcar um motor (e ao abrir), a Voz compara a memória
  livre com a necessidade estimada dos motores marcados (Chatterbox e
  Qwen3-TTS ~4 GB de RAM; Kokoro ~1 GB; Higgs ~3,5 GB de VRAM + 1 GB de RAM).
  Quando não há o suficiente, aparece uma faixa de atenção clara (ex.: "A GPU
  tem 0,6 GB livres e o Higgs precisa de cerca de 3,5 GB. Feche o que usa a
  GPU ou desmarque o Higgs."). É **só aviso**: gerar continua liberado.
- **Gerar/Cancelar:** progresso "motor M de N · arquivo F de G · trecho K de
  T · m:ss", tempo e RTF. Trechos prontos ficam em cache (separado por motor)
  e a geração continua de onde parou; cancelar não perde os trechos
  concluídos. A estimativa usa o RTF típico de cada motor, somado na
  sequência.
- **Resultado:** player embutido e **Salvar WAV…**.
- **Zoom** (no topo): **−**, **100%** e **+** mudam o tamanho da interface entre
  50% e 200%, também com Ctrl + +, Ctrl + -, Ctrl + 0 ou Ctrl + roda do mouse. O
  valor fica salvo. No modo servidor, use o zoom do navegador.
- **Vídeos de ajuda** (no topo): lista os vídeos publicados e os toca na
  própria janela; precisa de internet. "Baixar vídeo" abre o arquivo no
  navegador. No modo servidor o botão não aparece.
- **Configurações** (recolhível): caminhos do Higgs, do Python e do Whisper,
  pasta de saída e a verificação de atualizações.

A Voz **não controla o launcher**: a geração só gera. Nenhum serviço do
launcher é consultado, iniciado ou parado pela Voz; quem escolhe o que fica
rodando é o próprio launcher. A Voz nunca mata processos além do
`higgs_cli`/worker Python desta geração e nunca passa `--temperature`.

## Instalar os motores

Chatterbox, Qwen3-TTS e Kokoro precisam de Python e de pesos grandes. A Voz
prepara tudo e **só baixa depois da sua confirmação**, mostrando nome, origem e
tamanho de cada item.

**Pelo app:** abra **Preparar motores**, escolha os motores e confirme cada
download. Ao fim, o teste do motor passa e o Python do ambiente é configurado.

**Sem janela (terminal):**

```bash
npm run build
node build/setup-cli.js --motores kokoro,qwen [--sim] [--pasta <dir>]
```

- `--motores`: lista separada por vírgula (`chatterbox`, `qwen`, `kokoro`).
- `--sim`: confirma todos os downloads sem perguntar (cada item ainda é
  impresso). Sem ele, cada item pergunta `Baixar <nome> de <origem> (<tamanho>)? [s/N]`;
  resposta vazia é "não".
- `--pasta`: onde ficam o uv e o ambiente (padrão `~/.voz`).
- Ctrl+C cancela e encerra os processos filhos.
- Ao fim, o comando mostra o caminho do Python do ambiente: configure-o na Voz.
  Sai com código 0 se todos os motores passaram no
  teste; senão, com 1.

## Transcrever (fala → texto)

A aba **Transcrever** converte arquivos de áudio em `.txt` (e `.srt`) com o
`whisper-cli` do [whisper.cpp](https://github.com/ggml-org/whisper.cpp). O
pacote do Windows traz a versão para CPU; para usar a GPU (Vulkan), compile o
whisper.cpp como descrito abaixo. O processo nasce e morre **por arquivo** — nada de VRAM fica preso
entre transcrições — e o áudio nunca sai da máquina.

### Requisitos

- **Windows:** o instalador já traz o `whisper-cli`, o `whisper-server` (CPU) e
  o modelo `ggml-large-v3-turbo-q5_0.bin` (desde a v0.4.2). Nada a compilar nem
  a baixar; a aba já vem configurada.
- **Linux, ou para trocar de modelo/usar a GPU (alternativa):** compile o
  [whisper.cpp](https://github.com/ggml-org/whisper.cpp) com Vulkan, baixe um
  modelo `ggml-*.bin` e aponte os dois na seção **Transcrição** das
  Configurações (no Linux os campos começam vazios):

  ```bash
  git clone https://github.com/ggml-org/whisper.cpp
  cd whisper.cpp
  cmake -B build-vk -DGGML_VULKAN=ON
  cmake --build build-vk --config Release --target whisper-cli
  ./models/download-ggml-model.sh large-v3-turbo
  ```

  O executável sai em `build-vk/bin/whisper-cli` e o modelo em `models/`. A aba
  fica desabilitada com a razão quando o executável ou o modelo não existe.
- **ffmpeg (opcional).** WAV, MP3, FLAC e OGG Vorbis vão direto ao
  `whisper-cli`. M4A, MP4, OPUS, WEBM, AAC e o **OGG com Opus** (mensagem de
  voz do WhatsApp) precisam de conversão para WAV 16 kHz mono num arquivo
  temporário: com o `ffmpeg` no PATH, é ele que converte; sem ele, o próprio
  Voz converte no desktop arquivos de até 8 MiB (cerca de 40 min de mensagem
  de voz). Acima disso, ou no modo servidor, o arquivo mostra
  **"Formato não suportado sem o ffmpeg"** e a fila segue.

### Como usar

1. **Abrir arquivos** monta a fila (cada item tem × para remover).
2. Escolha o **Idioma** (Português ou Automático) e a **Saída** (`.txt` e/ou
   `.srt`).
3. **Transcrever** mostra "arquivo F de G · % · tempo" e **Cancelar** mata só o
   `whisper-cli` desta transcrição, por PID.
4. Cada resultado mostra o texto, **Copiar** e **Abrir pasta**. Em cada
   resultado da aba **Falar**, **Transcrever este áudio** leva aquele WAV para
   a fila e começa — sem mexer na fila atual.

Nunca sobrescreve: se a saída já existe, grava `nome (2).txt`, `nome (3).txt`…
Gerar e transcrever **não rodam ao mesmo tempo**. A memória do Whisper (~2 GB
de VRAM + 1 GB de RAM) entra no aviso de memória; é **só aviso**, transcrever
continua liberado.

## Ditado (falar → texto)

Na aba **Transcrever**, o bloco **Ditado** grava o microfone e transcreve a fala:
clique em **● Gravar**, fale e clique em **■ Parar**. O texto aparece no campo
logo abaixo, com **Copiar** e **Enviar para Falar** (leva o texto para a
caixa da aba Falar). Cada ditado dura no máximo **5 minutos** — ao chegar no
limite, a gravação para sozinha e transcreve. Enquanto grava, o botão e o relógio
mostram o andamento.

O atalho global **Ctrl+Alt+Espaço** (Configurações › Transcrição › **Atalho do
ditado**) faz o mesmo com o Voz aberto, **mesmo minimizado**. Com o Voz
minimizado, uma **janelinha flutuante** sem foco mostra "● Gravando 0:07 —
Ctrl+Alt+Espaço para parar" e, ao final, os avisos por 3 s.

Ao terminar, a opção **Colar no app em uso** (ligada por padrão) cola o texto no
app em foco: o Voz guarda o que você tinha na área de transferência (texto, HTML
e imagem), escreve o texto ditado, envia o `Ctrl+V` e restaura a área de
transferência ~0,5 s depois. Se a janela do Voz estiver em foco ao terminar, o
texto vai para o bloco **Ditado**, **sem** colar.

### Motor e GPU/CPU

O ditado usa o **`whisper-server`** do whisper.cpp, carregado **sob demanda** no
primeiro ditado e reaproveitado nos seguintes (com o modelo já carregado, uma
frase curta volta em poucos segundos). O servidor fica só em `127.0.0.1`, numa
porta livre escolhida pelo Voz, e é encerrado por PID após **10 minutos
ociosos**, ao sair do Voz e — **só no modo GPU** — antes de gerar ou transcrever
arquivos, para liberar a VRAM. Na CPU esse fechamento prévio não é preciso.

O executável fica ao lado do `whisper-cli` (mesma pasta) e é configurado em
Configurações › Transcrição › **Servidor do Whisper (whisper-server)**; o padrão
Windows é `C:\whisper\whisper.cpp\build-vk\bin\Release\whisper-server.exe`, e no
Linux o campo começa vazio. Na mesma seção, **Rodar o Whisper na** escolhe
**[GPU]** (padrão) ou **[CPU]** — a opção vale para o `whisper-cli` e o
`whisper-server`. Na CPU o Whisper roda sem GPU (argumento `-ng`) e o aviso de
memória passa a pedir ~2 GB de **RAM** em vez de VRAM. Trocar a opção reinicia o
servidor, se estiver aberto.

Para compilar o `whisper-server` junto do `whisper-cli` (mesmo projeto):

```powershell
cd C:\whisper\whisper.cpp
cmake --build build-vk --config Release --target whisper-cli whisper-server
```

### Limitações do colar

- **Windows:** o `Ctrl+V` sai por PowerShell com `SendInput`, sem instalar nada
  (o texto vai só pela área de transferência, nunca na linha de comando). Apps
  **elevados** (executados como administrador) podem bloquear o envio; nesse caso
  o texto fica na área de transferência e aparece **"Texto copiado; cole com
  Ctrl+V"**. Não é preciso rodar o Voz como administrador.
- **Linux:** usa `wtype` (Wayland) ou `xdotool` (X11) quando existem; sem eles, o
  texto só é copiado e aparece **"Texto copiado; cole com Ctrl+V"**.
- Se a captura da área de transferência falhar, o Voz **não** mexe nela (nem
  cola): o texto fica no bloco **Ditado** para você copiar à mão.
- Se o atalho já estiver em uso por outro programa, as Configurações avisam e o
  ditado continua pelo botão **Gravar**.

Outros avisos: **"Não ouvi nada"** (nenhum texto reconhecido), **"Microfone
indisponível"** (permissão negada ou sem microfone) e **"O servidor do Whisper
não iniciou"**. O ditado usa a mesma trava de gerar e transcrever: **nunca roda
junto** com eles. O microfone é liberado só para a janela do Voz; o WAV do
ditado vai direto na requisição ao servidor local e **não é gravado em disco**.

## Linha de comando

A Voz aceita argumentos ao abrir e ao abrir uma segunda instância (que traz a
janela para frente e marca a seleção). Ao ser aberta pelo launcher, mostra na
tela o aviso **"Aberto pelo launcher: …"** com os motores e o modelo
recebidos:

- `--engine=<ids>`: marca os motores separados por vírgula
  (`chatterbox`, `higgs`, `qwen`, `kokoro`). Id desconhecido ou indisponível
  mostra um aviso e **não altera** a seleção.
- `--model=<caminho absoluto .gguf>`: usa esse modelo no Higgs **só nesta
  sessão** (nunca é gravado na configuração). O arquivo precisa existir e ter
  extensão `.gguf`; vale apenas para o Higgs.

Exemplo:

```powershell
Voz.exe --engine=chatterbox --model=C:\models\HiggsTTS3\higgs-v3-tts-q8_0.gguf
```

## Modo servidor

O Voz também roda sem janela: um servidor Node serve a mesma interface no
navegador, protegida por token. Serve para uma VPS, para o Colab ou para usar o
Voz de outra máquina.

```bash
npm ci
npm run setup -- --motores kokoro --sim   # instala os motores Python (uv)
npm run servidor
```

Ao subir, o servidor imprime uma vez o link de acesso:
`Voz no navegador: http://127.0.0.1:8790/?token=<token>`. Abra o link: o token
vira o cookie `voz_token` e você é levado para `/`.

Opções de `npm run servidor`:

- `--porta <n>`: porta (padrão `8790`).
- `--host <endereço>`: endereço de escuta (padrão `127.0.0.1`).
- `--novo-token`: gera um token novo e invalida o anterior.
- `--pasta <dir>`: pasta de dados (padrão `~/.voz`, a mesma do
  `npm run setup`; o servidor usa o `python-env` dela se `config.python`
  estiver vazio).

O token vem da variável `VOZ_TOKEN` (pelo menos 32 caracteres entre
`A-Z a-z 0-9 . _ ~ -`) ou, se ela não existir, do arquivo `<pasta>/config/token`,
criado na primeira execução e mantido entre reinícios.

**Segurança.** O link com token dá acesso total ao Voz: não o compartilhe. Fora
do seu computador, prefira um túnel ou um proxy reverso com HTTPS (nginx,
Caddy) na frente do servidor, que continua em `127.0.0.1`. Use
`--host 0.0.0.0` só de propósito, e nunca sem HTTPS na frente.

**Diferenças no navegador.** Não há ditado, colar no app ativo, atalho global
nem atualização automática. Arquivos de referência são enviados por upload (até
50 MB por arquivo), e "abrir pasta" e "mostrar item" viram download.

### Colab

O notebook [`colab/Voz.ipynb`](colab/Voz.ipynb) monta tudo no Google Colab:
clona o repositório, instala o Node 22 e o Kokoro, sobe o servidor e abre um
túnel `cloudflared`; a última célula imprime o link `.../?token=...`. Sem GPU,
os motores Python rodam em CPU e o Higgs aparece como indisponível, com a razão.
O ambiente do Colab é temporário: ao fechar a sessão, os dados somem.

> **Atenção ao túnel:** não reescreva o cabeçalho `Host` (por exemplo com
> `cloudflared --http-host-header`). O servidor confere o `Host` contra a
> origem da requisição e, com ele reescrito, todo `POST` responde 403.

## Atualizações

A Voz verifica as releases do GitHub do repositório `valmorbida4-eng/Voz` ao
abrir e uma vez por dia (opção nas Configurações). No Windows, se houver uma
versão nova com o instalador `Voz-Setup-<versão>-win-x64.exe` e o `.sha256`
correspondente, aparece "Nova versão disponível" e o botão "Baixar e
instalar"; o instalador é baixado, conferido pelo SHA-256 e executado por um
auxiliar que espera a Voz fechar. No Linux a Voz só avisa e abre a página da
release.

## Desenvolvimento

Use Node.js 22.18 ou superior e npm. Todo o código é TypeScript: o app em `src/*.ts` (compilado para `build/`) e os scripts e testes em `.cts`, que o Node roda direto (remoção de tipos) e o `npm run typecheck` confere. As três dependências diretas de
desenvolvimento são Electron, TypeScript e electron-builder, com versões
fixas.

```powershell
npm ci
npm start
npm test
npm run smoke:ui
npm run dist:win
```

Execute `npm run dist:win` ou `npm run dist:linux` no sistema
correspondente; cada pacote sai em `dist/` com seu `.sha256`. No Linux, a
criação de RPM exige `rpm`. O workflow **CI/CD**
(`.github/workflows/ci-cd.yml`) valida a `developer` (npm ci, testes e smoke da
interface no Windows) e, no push da `main` ou de uma tag `vX.Y.Z`, gera os
pacotes em runners Windows e Linux (x64 e ARM64) e publica a release com os
instaladores e seus `.sha256`. A remoção do aplicativo
preserva o perfil.

A janela carrega apenas recursos locais, com CSP restritiva. O processo
de renderização fica isolado e pede operações específicas ao processo
principal. Consulte [Segurança e privacidade](SECURITY.md) e os desenhos em
[docs/2026-12-05-voz-design.md](docs/2026-12-05-voz-design.md) e
[docs/2026-12-06-motores-design.md](docs/2026-12-06-motores-design.md).

### Publicar um vídeo de ajuda

Os vídeos não entram no instalador nem no Git. Cada lote fica numa release
própria, marcada como pré-release para não virar a "Latest" nem confundir a
atualização automática:

```powershell
gh release create videos-ajuda-0.8.0 --prerelease --title "Vídeos de ajuda (v0.8.0)" --notes "Vídeos de ajuda do Voz. Não é uma versão do programa." video.mp4 video-legendado.mp4
```

Depois acrescente a entrada em [docs/help-videos.json](docs/help-videos.json)
(`version` é a versão do Voz mostrada no vídeo) e leve para a `main`: o Voz lê
a lista de lá, sem precisar de versão nova. Publique a release antes da lista.
Para trocar um lote já publicado, use outra tag, como `videos-ajuda-0.8.0-1`.

## Desvios do padrão

Decisões registradas em 2026-12-06 (o quê, por quê e quando), conforme a Planta
do Padrão (`Modelos_Apps_Pessoal`). O que é dispensado aqui é o que não se aplica
a um aplicativo de desktop local; o restante do padrão continua valendo.

- **Stack Electron/TypeScript em vez de .NET/Vue** (`A01`–`A11`, `B01`–`B09`,
  `C01`–`C03`, `D01`–`D03`): a Voz é um aplicativo **desktop** que roda na
  máquina do usuário e chama os motores de fala (Higgs e o worker Python) na
  própria máquina — não é um site com back-end, banco de dados e laboratório
  de dados. Do front, o que se aplica (identidade visual e temas — Setor E)
  segue o padrão.
- **Sem Docker/GHCR/compose/runner self-hosted** (`G07`, `G08`, `G09`, `G10`,
  `G11`): a distribuição é por **instalador** (NSIS no Windows; AppImage/DEB/RPM
  no Linux), publicado nas releases do GitHub — não há imagem de container,
  `docker-compose.yml` nem servidor de deploy.
- **Sem Admin fixo nem usuários locais** (`F01`, `F02`, `F04`, `F07`): app local
  de **um usuário**, sem login, cadastro de usuários ou `.env` de servidor. Não
  há segredo no repositório: a Voz não guarda nem usa token de API.
- **Repositório PÚBLICO** por decisão explícita do usuário em 2026-12-06
  (a Planta nasce com repositório privado): distribuição aberta e atualização
  automática pelas releases do GitHub. Não há segredos no repositório e o Voz
  funciona inteiramente na máquina local.
- **`H02` — graphify:** o `graphify-out/` será gerado pelo mantenedor com
  `/graphify`; ainda não está versionado.

## Licença

O código do Voz é distribuído sob a [licença MIT](LICENSE). O HiggsTTS.cpp
e o llama-desktop-launcher são projetos separados, com licenças próprias.
