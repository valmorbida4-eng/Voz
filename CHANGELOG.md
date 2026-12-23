# Histórico de versões

Todas as mudanças relevantes são documentadas aqui.
Formato: [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) · Versionamento: [SemVer 2.0.0](https://semver.org/lang/pt-BR/).

## [0.8.0] - 2026-12-22

### Adicionado
- Botão "Vídeos de ajuda" no topo: lista os vídeos publicados e toca na própria janela, com tela cheia e "Baixar vídeo". A lista vem do repositório (`docs/help-videos.json`) e os arquivos ficam em releases `videos-ajuda-X.Y.Z`, então um vídeo novo aparece sem atualizar o Voz. Os dois primeiros são a apresentação do Voz, em português e com legendas em inglês.
- Zoom da interface no topo (−, 100%, +), entre 50% e 200%, também com Ctrl + +, Ctrl + -, Ctrl + 0 e Ctrl + roda do mouse. O valor fica salvo.

### Segurança
- Electron 45.8.2 (era 45.4.1).
- Ferramentas que geram os instaladores: `tar`, `plist` e `semver` em versões sem as vulnerabilidades conhecidas. Elas não fazem parte do programa instalado.

## [0.7.2] - 2026-12-14

### Corrigido
- Transcrever: mensagem de voz do WhatsApp (`.ogg` com Opus) falhava com "whisper-cli terminou com código 11", porque todo `.ogg` ia direto ao `whisper-cli`, que só lê Ogg Vorbis. O codec agora é reconhecido pelo conteúdo do arquivo.
- Transcrever: sem `ffmpeg` no PATH, o próprio Voz converte no desktop os áudios que o `whisper-cli` não lê (OGG com Opus, M4A, MP4, OPUS, WEBM, AAC) de até 8 MiB, em vez de recusar com "Formato não suportado sem o ffmpeg".

## [0.7.1] - 2026-12-14

### Alterado
- Seção "Voz": os botões de renomear e remover ficam ao lado da lista de vozes, na mesma altura dela e com ícones desenhados (antes eram emojis miúdos sobre o rótulo); a coluna só alarga quando esses botões aparecem; "+ Mais vozes…" vira um botão discreto na linha do rótulo.

## [0.7.0] - 2026-12-14

### Adicionado
- "Mais vozes…": link e instruções de onde baixar as gravações do Common Voice (página oficial da Mozilla, pacote de português do Brasil com cerca de 120 MB). Aparecem nas Configurações, no aviso de arquivo não encontrado e no README.

### Corrigido
- "Mais vozes…": aceita o corpus completo do Common Voice baixado da Mozilla (`cv-corpus-<versão>-pt.tar.gz`, cerca de 5 GB). Antes o `train.tsv` só era achado na pasta `pt-BR` ou um nível abaixo da raiz, e o corpus completo o traz dois níveis abaixo; a tela terminava em "não contém train.tsv" depois de extrair tudo.
- "Mais vozes…": de arquivos com 1 GiB ou mais, o Voz extrai só o `train.tsv` e os trechos listados nele, com um leitor próprio de `.tar.gz`, em vez de extrair os ~200 mil arquivos com o `tar` do sistema. Se o leitor não entender o arquivo, cai na extração completa de antes.

## [0.6.1] - 2026-12-14

### Corrigido
- Atualização: o prazo do download do instalador deixa de ser fixo em 3 minutos e passa a crescer com o tamanho do arquivo (mínimo de cerca de 1 Mbit/s); o download só é cortado antes se ficar 60 s sem receber dados. Com o instalador acima de 600 MiB, o prazo fixo fazia a atualização falhar em conexões abaixo de ~27 Mbit/s.
- Atualização: quando há versão nova mas o instalador não pode ser baixado pelo app (sem pacote, sem SHA-256 ou acima do limite de tamanho), o topo mostra "Baixar versão X" e abre a página da release. Antes o aviso ficava só dentro das Configurações, e quem estava na 0.4.1 não via que a 0.4.2 em diante existia.

## [0.6.0] - 2026-12-12

### Adicionado
- Assistente "Preparar motores" (abre na primeira execução e pelo botão "Instalar motores…" nas Configurações): mostra o estado de cada motor e instala o Kokoro, o Chatterbox e o Qwen3-TTS num ambiente Python próprio criado com o uv. Antes de cada download mostra nome, origem e tamanho e pede confirmação; exibe progresso e log, avisa se o numpy mudou de versão, testa cada motor e só então passa a usar o ambiente novo. O Higgs ganha os passos e os links para instalar à mão.
- Instalação sem janela: `npm run setup -- --motores kokoro` (pergunta antes de cada download; `--sim` confirma tudo).
- Modo servidor: `npm run servidor` serve a mesma interface no navegador, protegida por token (o link com o token aparece ao subir e vira cookie no primeiro acesso). Arquivos de referência vão por upload; o áudio gerado toca e baixa no navegador. Notebook `colab/Voz.ipynb` para rodar no Google Colab com túnel cloudflared.

### Alterado
- README: o Whisper já vem no instalador do Windows; compilar o whisper.cpp ficou só como alternativa.

## [0.5.0] - 2026-12-11

### Adicionado
- Navegador "Mais vozes…" na aba Falar: lê o arquivo do Common Voice local (`.tar.gz`), filtra pessoas por sexo, sotaque e idade, toca uma amostra e adiciona a voz em `extras/` juntando trechos até cerca de 10 s. O mp3 é decodificado no próprio Voz, sem ffmpeg.
- Vozes extras com nome legível ("Mulher · carioca"), vindo de um `.json` ao lado do `.wav`; podem ser renomeadas e removidas.
- Campo do arquivo do Common Voice nas Configurações.

## [0.4.2] - 2026-12-09

### Adicionado
- Ditado pronto na primeira abertura no Windows: o instalador traz o whisper.cpp CPU oficial (b5907), as DLLs do runtime do Visual C++ e o modelo multilíngue `ggml-large-v3-turbo-q5_0`. Funciona sem internet e sem GPU.
- O Voz localiza o Whisper embutido sozinho; em atualizações, caminhos personalizados que ainda existem são preservados.

### Alterado
- O Whisper roda na CPU por padrão (GPU continua nas Configurações).
- Limite de tamanho do instalador na atualização automática passou para 1 GB.

### Corrigido
- Ditado: antes de gravar, o Voz confere se o `whisper-server` e o modelo `.bin` existem; se faltar algum, diz qual arquivo e abre as Configurações no campo certo.
- Links para baixar o whisper.cpp (GitHub) e os modelos ggml (Hugging Face) nas Configurações.
- Mensagens distintas para falha ao capturar o microfone (bloqueado, ausente, ocupado por outro app), falha ao iniciar o gravador e falha no Whisper.

## [0.4.1] - 2026-12-09

### Corrigido
- Atualização disponível agora aparece no topo da tela (botão "Atualizar para…"), não só nas Configurações.
- Versão do Voz visível no topo.
- `Voz.exe` identificado como Voz (nome, versão, empresa e ícone), não mais como Electron.

## [0.4.0] - 2026-12-09

### Adicionado
- **Ditado pelo microfone** (aba Transcrever): bloco **Ditado** com
  **Gravar/Parar**, relógio de gravação e o texto ditado num campo com **Copiar**
  e **Enviar para Falar** (leva o texto para a caixa da aba Falar). Cada ditado
  dura no máximo **5 minutos** — ao atingir o limite, para sozinho e transcreve.
- **Atalho global do ditado** (padrão `Ctrl+Alt+Espaço`, configurável em
  Configurações › Transcrição › "Atalho do ditado"): inicia e para a gravação com
  o Voz aberto, **mesmo minimizado**; aí uma janelinha flutuante sem foco mostra
  a gravação ("● Gravando 0:07 — Ctrl+Alt+Espaço para parar") e os avisos por 3 s.
  Atalho já em uso por outro programa → aviso nas Configurações, e o ditado segue
  pelo botão.
- **Colar no app em uso** (ligada por padrão): guarda a área de transferência
  (texto, HTML e imagem), escreve o texto ditado, envia `Ctrl+V` ao app em foco e
  **restaura** a área de transferência ~0,5 s depois. No Windows o `Ctrl+V` sai
  por PowerShell com `SendInput` (sem instalar nada, sem o texto na linha de
  comando); no Linux por `wtype`/`xdotool`. App elevado no Windows ou Linux sem
  as ferramentas → o texto fica copiado com o aviso "Texto copiado; cole com
  Ctrl+V". Com o Voz em foco, o texto vai só para o bloco Ditado.
- **`whisper-server` sob demanda** para o ditado: sobe no primeiro ditado, é
  reaproveitado nos seguintes e é encerrado por PID após 10 min ociosos, ao sair
  do Voz e — só no modo GPU — antes de gerar ou transcrever arquivos. O servidor
  roda só em `127.0.0.1`, numa porta livre escolhida pelo Voz.
- **GPU ou CPU no Whisper** (Configurações › Transcrição › "Rodar o Whisper na"):
  escolha **[GPU]** (padrão) ou **[CPU]**, valendo para o `whisper-cli` e o
  `whisper-server`; na CPU o Whisper roda sem GPU (argumento `-ng`) e o aviso de
  memória passa a pedir ~2 GB de RAM em vez de VRAM. Trocar a opção reinicia o
  servidor, se estiver aberto.

### Alterado
- A permissão de microfone é liberada só para a janela do Voz. O ditado usa a
  mesma trava de gerar/transcrever (nunca rodam juntos) e não grava áudio em
  disco: o WAV 16 kHz vai direto na requisição ao servidor local.

## [0.3.0] - 2026-12-08

### Adicionado
- **Aba Transcrever:** fila de arquivos de áudio transcrita para `.txt` e/ou
  `.srt` com o `whisper-cli` do [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
  (Vulkan), em português ou com detecção automática de idioma. WAV, MP3, FLAC e
  OGG vão direto; M4A, MP4, OPUS, WEBM e AAC entram com o `ffmpeg` no PATH
  (convertidos para WAV 16 kHz mono num temporário); sem ele, o arquivo mostra
  "Formato não suportado sem o ffmpeg" e a fila segue. Nunca sobrescreve: a
  saída existente vira `nome (2).txt`/`.srt` (mesmo número para o par).
- **Transcrição na tela:** progresso "arquivo F de G · % · tempo", **Cancelar**
  (mata só o `whisper-cli`/`ffmpeg` desta transcrição, por PID), texto do
  resultado com **Copiar** e **Abrir pasta**, e o atalho **Transcrever este
  áudio** em cada resultado da aba Falar (transcreve só aquele WAV, sem mexer
  na fila). Gerar e transcrever nunca rodam ao mesmo tempo.
- **Configuração do Whisper** (seção "Transcrição" nas Configurações): caminhos
  do `whisper-cli` e do modelo, idioma (Português ou Automático) e a opção de
  gerar `.srt`. Padrões Windows: `C:\whisper\whisper.cpp\build-vk\bin\Release\whisper-cli.exe`
  e `C:\models\whisper\ggml-large-v3-turbo.bin`; no Linux os campos começam
  vazios. A aba fica desabilitada com a razão quando o executável ou o modelo
  não existe.
- **Aviso de memória do Whisper:** a faixa de RAM/VRAM passa a considerar os
  ~2 GB de VRAM + 1 GB de RAM do modelo turbo. É só aviso; transcrever continua
  liberado.

## [0.2.1] - 2026-12-06

### Corrigido
- Configurações viram um `<dialog>` nativo: foco preso, página inerte, Esc e clique fora fecham.
- Fita de progresso só informa valores quando há total; o texto do progresso não é anunciado a cada trecho.
- Menu de tema com botões `aria-pressed`; tokens de cor com `light-dark()`; `accent-color`, `scrollbar-color` e suporte ao Alto Contraste do Windows.
- Alvo de 24 px no × da fila e `autocomplete="off"` no nome do arquivo.

### Alterado
- Scripts e testes em TypeScript (`.cts`) com `npm run typecheck`; requer Node.js 22.18+.

## [0.2.0] - 2026-12-06

- **Seletor de tema** no padrão da planta: botão de ícone redondo no canto direito
  da barra superior abre o menu **Tema** com **Claro**, **Escuro** e **Automático
  (sistema)**; o item em uso fica destacado, a escolha aplica na hora e fecha o
  menu, e fica salva no `localStorage` na chave `tema` (padrão `sistema`),
  acompanhando o `prefers-color-scheme` em tempo real. Substitui a antiga
  alternância liga/desliga; as cores seguem apenas em variáveis CSS.
- **Logo própria** (`src/assets/logo.svg`, onda sonora nas cores do tema) na barra
  superior; dela saem o ícone do aplicativo (`build/icon.png` de 512px e
  `build/icon.ico`), usado no electron-builder e como ícone da janela.
- **Conformidade com o padrão Modelos_Apps_Pessoal:** `.ai-memory.toml`,
  `CLAUDE.md`/`AGENTS.md`, `verificar.ps1` com `-Producao`, skills de auditoria em
  `.claude/skills` (com `ORIGEM.md`), trava de branch `.githooks/pre-push` e o
  workflow **CI/CD** (valida a `developer` com npm ci, testes e smoke no Windows;
  publica a release da `main`/tag `vX.Y.Z` com os pacotes e seus `.sha256`). O que
  fica fora do padrão está registrado em "Desvios do padrão" no `README.md`.
- **Vários motores de fala:** caixas de marcar para Chatterbox, Higgs,
  Qwen3-TTS 0.6B Base e Kokoro (indisponíveis desabilitados com a razão vinda
  do probe do Python). Vários marcados geram em sequência — motor por motor,
  arquivo por arquivo, trecho por trecho, nunca dois ao mesmo tempo — com
  progresso "motor M de N · arquivo F de G · trecho K de T · m:ss". Com mais de
  um motor a saída é `<nome>-<motor>.wav`; com um, `<nome>.wav`. Ao terminar a
  parte de um motor Python, o worker é descarregado antes do próximo.
- **Vozes por motor:** padrão, alternativa e extras `extras/ref-cv-*.wav`
  (transcrição no `.txt` de mesmo nome); Chatterbox também oferece "Voz própria
  do modelo" e o Qwen usa o `.txt` como `ref_text`. Estimativa usa o RTF típico
  de cada motor, somado na sequência.
- **Sem controle do launcher:** a Voz não integra mais a API de controle do
  launcher. Saem o painel/selo "Launcher" do topo, o cliente da API, o token, o
  endereço e o executável do launcher e o diálogo de fechar o launcher ao sair.
  A geração só gera. Os argumentos de linha de comando `--engine`/`--model`
  continuam (o launcher abre a Voz assim), com o aviso **"Aberto pelo
  launcher: …"** na tela. Config antiga com campos do launcher (`launcherExe`,
  `apiUrl`, `token`, `tokenFile`) carrega sem erro, ignorando os campos extras.
- **Aviso de memória:** a seção Voz mostra a linha "Memória: RAM livre X de Y
  GB; VRAM livre X de Y GB" e, quando a memória livre não basta para os motores
  marcados, uma faixa de atenção clara (ex.: "A GPU tem 0,6 GB livres e o Higgs
  precisa de cerca de 3,5 GB. Feche o que usa a GPU ou desmarque o Higgs."). É
  só aviso: gerar continua liberado. A leitura de RAM/VRAM é falha-segura
  (sem dado → desconhecido) e atualiza ao abrir, ao marcar motor e a cada 10 s
  com a janela visível e ociosa.
- **Atualização automática** pelas releases do GitHub (repositório
  `valmorbida4-eng/Voz`): instalador `Voz-Setup-<versão>-win-x64.exe` conferido
  pelo `.sha256` da release; no Linux só avisa e abre a página. Verifica ao
  abrir e uma vez por dia (opcional), com "Nova versão disponível" e "Baixar e
  instalar".
- **Higgs** deixa de ser o único motor: a estimativa, o cache por trecho e o
  cancelamento passam a valer para todos.

## [0.1.0] - 2026-12-05

- Primeira versão do Voz.
- Geração de WAV com o `higgs_cli` a partir de texto colado ou fila de arquivos `.txt`, com voz padrão, alternativa ou outro WAV.
- Controle do llama-desktop-launcher pela API de controle: abre o launcher se fechado, para o servidor antes de gerar e aplica a escolha de fim (deixar parado, religar o mesmo modelo ou carregar outro).
- Trechos de até ~25 palavras, 0,6 s de silêncio entre parágrafos, limite de 10.000 caracteres e cache de trechos para continuar de onde parou.
- Progresso por arquivo e trecho, tempo, RTF, cancelamento, player e "Salvar WAV…".
- Instalador NSIS (Windows) e AppImage/DEB/RPM (Linux) com SHA-256, smoke de interface e workflow de empacotamento.
