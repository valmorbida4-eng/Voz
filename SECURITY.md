# Segurança e privacidade

Relate falhas de segurança pelo [canal de advisories do repositório](https://github.com/valmorbida4-eng/voz/security/advisories)
quando a opção de relato privado estiver disponível. Use um canal privado
com o mantenedor para compartilhar detalhes que possam expor dados.

O Voz funciona inteiramente na máquina local: não há telemetria, serviços
externos nem conteúdo remoto na janela. A CSP bloqueia scripts e conexões
de origem externa; o renderizador roda com `contextIsolation`, `sandbox`
e sem integração Node, e só acessa o processo principal pelos canais
explicitamente expostos, com verificação do remetente.

A Voz não fala com a API de controle do launcher: não usa token, endereço
nem executável do launcher. A geração só gera; nenhum serviço do launcher é
iniciado, parado ou consultado. Pela linha de comando (`--engine`/`--model`,
o contrato com que o launcher abre a Voz) só entram a seleção de motores e um
modelo de Higgs da sessão, sem privilégio extra. Cancelar a geração encerra
apenas os processos desta geração (o `higgs_cli` e o worker Python).

Os motores locais (Chatterbox/Qwen/Kokoro) rodam por um worker Python
próprio (`python/voz_worker.py`) iniciado sem shell, com o caminho do Python
escolhido por diálogo nativo. A comunicação é por linhas JSON em stdin/stdout
(nenhuma porta é aberta) e cada motor é descarregado ao fim da sua parte.
Cancelar encerra a árvore do processo Python desta geração (`killChild`).

Os caminhos de executáveis, modelo, tokenizador, Python, WAV de referência e
pasta de saída só podem ser definidos por diálogos nativos do processo
principal; o renderizador nunca envia um valor de caminho. A configuração
lida do disco é validada (caminhos absolutos e a pasta de saída não pode ser
a raiz de um volume); valores inválidos voltam ao padrão.

O processo principal faz duas conexões de saída por conta própria. A
primeira é a verificação de atualizações: consulta a API de releases do GitHub (`https://api.github.com`) e,
no Windows, baixa o instalador e o `.sha256` da release por `https://` do
GitHub. O download é recusado se redirecionar para endereço não HTTPS, o
tamanho tem limite e o SHA-256 é conferido tanto contra o digest informado
pela API quanto contra o arquivo `.sha256` publicado. A instalação integrada
roda um auxiliar do PowerShell que espera a Voz fechar, confere de novo o
SHA-256 do instalador e registra o resultado em `updates/last-update.json`.
No Linux nada é baixado: a Voz só avisa e abre a página da release.

A segunda é a lista de **Vídeos de ajuda** (`docs/help-videos.json` na
`main`, por `https://raw.githubusercontent.com`), lida só quando o usuário abre
essa janela, com prazo e limite de tamanho. O endereço de cada vídeo é montado
pelo Voz e só aponta para as releases `videos-ajuda-*` deste repositório. A CSP
da janela libera `media-src` apenas para os endereços de download do GitHub;
`connect-src` continua restrito à própria origem.

A leitura de áudio pela interface é restrita à pasta de cache e à pasta
de saída configurada e aceita apenas arquivos `.wav`. Caminhos são
comparados pelo caminho real e links simbólicos são recusados; ao gravar o
WAV final, um destino que seja link simbólico é recusado e a gravação usa
arquivo temporário na mesma pasta, seguida de renomeação. Processos filhos
(`higgs_cli` e worker Python) são abertos sem shell, com argumentos em array;
cancelar encerra somente a árvore do filho atual.

Textos, áudios gerados, cache de trechos e configurações ficam no perfil
do usuário e na pasta de saída escolhida, fora do código do projeto.
Roteiros e WAVs podem conter material sensível; revise o conteúdo antes
de compartilhá-los.

Na publicação, inclua o código e os artefatos de distribuição previstos.
Arquivos de ambiente, chaves, tokens, logs e dados de geração não fazem
parte do repositório. Revise também os metadados dos commits e qualquer
outro material anexado.
