# Segurança e privacidade

Relate falhas de segurança pelo [canal de advisories do repositório](https://github.com/valmorbida4-eng/voz/security/advisories)
quando a opção de relato privado estiver disponível. Use um canal privado
com o mantenedor para compartilhar detalhes que possam expor dados.

O Voz funciona inteiramente na máquina local: não há telemetria, serviços
externos nem conteúdo remoto na janela. A CSP bloqueia scripts e conexões
de origem externa; o renderizador roda com `contextIsolation`, `sandbox`
e sem integração Node, e só acessa o processo principal pelos canais
explicitamente expostos, com verificação do remetente.

O token de controle do launcher é lido da variável
`DEPTRIAGEM_LAUNCHER_TOKEN` ou do arquivo `control-api-token.txt` do
perfil do launcher. Um token colado na interface fica gravado em
`config.json` no perfil do usuário (`%APPDATA%\Voz` no Windows), sem
criptografia adicional; prefira o arquivo ou a variável de ambiente em
máquinas compartilhadas. O token não aparece em logs nem em arquivos de
áudio. A API de controle deve permanecer ligada apenas em `127.0.0.1`. A
Voz aceita só `http://` em `127.0.0.1`, `localhost` ou `[::1]`, sem
usuário/senha, caminho, consulta ou fragmento, e recusa redirecionamentos;
cada pedido tem prazo de 5 s e a espera total pelo launcher, de 60 s.
Cancelar a geração aborta os pedidos pendentes.

Os caminhos de executáveis, modelo, tokenizador, arquivo de token, WAV de
referência e pasta de saída só podem ser definidos por diálogos nativos do
processo principal; o renderizador nunca envia um valor de caminho. A
configuração lida do disco é validada (caminhos absolutos e a pasta de
saída não pode ser a raiz de um volume); valores inválidos voltam ao padrão.

A leitura de áudio pela interface é restrita à pasta de cache e à pasta
de saída configurada e aceita apenas arquivos `.wav`. Caminhos são
comparados pelo caminho real e links simbólicos são recusados; ao gravar o
WAV final, um destino que seja link simbólico é recusado e a gravação usa
arquivo temporário na mesma pasta, seguida de renomeação. Processos filhos (`higgs_cli` e launcher) são
abertos sem shell, com argumentos em array; cancelar encerra somente o
PID do filho atual. O servidor do launcher só é parado pela API de
controle, nunca por PID ou nome de processo.

Textos, áudios gerados, cache de trechos e configurações ficam no perfil
do usuário e na pasta de saída escolhida, fora do código do projeto.
Roteiros e WAVs podem conter material sensível; revise o conteúdo antes
de compartilhá-los.

Na publicação, inclua o código e os artefatos de distribuição previstos.
Arquivos de ambiente, chaves, tokens, logs e dados de geração não fazem
parte do repositório. Revise também os metadados dos commits e qualquer
outro material anexado.
