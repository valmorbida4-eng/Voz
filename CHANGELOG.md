# Histórico de versões

## 0.1.0

- Primeira versão do Voz.
- Geração de WAV com o `higgs_cli` a partir de texto colado ou fila de arquivos `.txt`, com voz padrão, alternativa ou outro WAV.
- Controle do llama-desktop-launcher pela API de controle: abre o launcher se fechado, para o servidor antes de gerar e aplica a escolha de fim (deixar parado, religar o mesmo modelo ou carregar outro).
- Trechos de até ~25 palavras, 0,6 s de silêncio entre parágrafos, limite de 10.000 caracteres e cache de trechos para continuar de onde parou.
- Progresso por arquivo e trecho, tempo, RTF, cancelamento, player e "Salvar WAV…".
- Instalador NSIS (Windows) e AppImage/DEB/RPM (Linux) com SHA-256, smoke de interface e workflow de empacotamento.
