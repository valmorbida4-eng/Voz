# Voz

Aplicativo desktop de texto para fala: gera arquivos WAV com o
[HiggsTTS.cpp](https://github.com/valmorbida4-eng/HiggsTTS.cpp) (`higgs_cli`) e
controla o [llama-desktop-launcher](https://github.com/valmorbida4-eng/llama-desktop-launcher)
pela API de controle local, liberando a GPU antes de gerar. A janela usa
**Electron 45**, HTML, CSS e TypeScript puro. O pacote não declara
dependências npm de produção.

## Requisitos

- **Launcher com a API de controle ligada (card 08).** Sem a API ligada, a
  Voz não para nem inicia o servidor e a geração não começa. O token é lido
  da variável `DEPTRIAGEM_LAUNCHER_TOKEN`, do arquivo
  `control-api-token.txt` do launcher ou colado nas Configurações.
- **HiggsTTS.cpp compilado** (`higgs_cli`), modelo `.gguf` e tokenizador
  `.json`, além de um WAV de voz de referência.
- **Windows:** os caminhos padrão apontam para
  `C:\higgs\HiggsTTS.cpp\build-vk\bin\higgs_cli.exe`,
  `C:\models\HiggsTTS3\higgs-v3-tts-q8_0.gguf`,
  `C:\models\HiggsTTS3\higgs_tts_v3_tokenizer.json` e as vozes em
  `C:\higgs\vozes`. Tudo pode ser ajustado nas Configurações.
- **Linux:** compile o HiggsTTS.cpp e aponte o `higgs_cli`, o modelo e o
  tokenizador nas Configurações (os campos começam vazios). O launcher
  padrão é o AppImage escolhido por você e o token fica em
  `~/.config/llama-desktop-launcher/control-api-token.txt`.

## Instalar e usar

| Sistema | Pacote | Arquitetura |
| --- | --- | --- |
| Windows | `Voz-Setup-0.1.0-win-x64.exe` | x64 |
| Linux | AppImage, DEB ou RPM | x64 e ARM64 |

No Windows, abra o instalador e use o menu Iniciar ou o atalho. No Linux,
use o menu da distribuição após instalar DEB/RPM ou execute o AppImage.
Os pacotes acompanham um arquivo de SHA-256. Os instaladores são
distribuídos sem assinatura digital.

Na tela:

- **Servidor do launcher:** estado atual, seletor de modelo e botões
  Iniciar/Parar. Se o launcher estiver fechado, a Voz o abre e espera a
  API responder (até 60 s).
- **Texto:** cole o roteiro (até 10.000 caracteres) ou use
  **Abrir textos…** para montar uma fila de `.txt`; cada arquivo gera um
  WAV com o mesmo nome na pasta de saída.
- **Opções de geração:** voz de referência (padrão, alternativa ou outro
  WAV), pasta de saída e **Depois de gerar** (deixar parado, religar o
  mesmo modelo ou carregar outro). A escolha é lembrada entre usos.
- **Gerar/Cancelar:** progresso "arquivo N de M · trecho K de T · m:ss",
  tempo e RTF. Trechos prontos ficam em cache e a geração continua de
  onde parou; cancelar não perde os trechos concluídos.
- **Resultado:** player embutido e **Salvar WAV…**.
- **Configurações** (recolhível): caminhos do Higgs, do launcher, API e
  token.

O servidor do launcher é sempre parado pela API antes de gerar; a Voz
nunca mata processos além do `higgs_cli` desta geração e nunca passa
`--temperature`.

## Desenvolvimento

Use Node.js 22.12 ou superior e npm. As três dependências diretas de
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
criação de RPM exige `rpm`. O workflow **Build installers**
(`.github/workflows/build.yml`) roda testes e empacotamento em runners
Windows e Linux (x64 e ARM64); o smoke da interface (`npm run smoke:ui`)
roda só no Windows no CI. Para o canal estável, anexe cada
pacote e seu SHA-256 à release da tag `vX.Y.Z`. A remoção do aplicativo
preserva o perfil.

A janela carrega apenas recursos locais, com CSP restritiva. O processo
de renderização fica isolado e pede operações específicas ao processo
principal. Consulte [Segurança e privacidade](SECURITY.md) e o desenho em
[docs/2026-12-05-voz-design.md](docs/2026-12-05-voz-design.md).

## Licença

O código do Voz é distribuído sob a [licença MIT](LICENSE). O HiggsTTS.cpp
e o llama-desktop-launcher são projetos separados, com licenças próprias.
