# Modo servidor (interface pelo navegador) — design

## Intenção
Rodar o Voz numa VPS ou no Google Colab e usar a mesma interface pelo
navegador. O acesso é só do dono, protegido por token, como no launcher.

## Objetivos
- Comando `node dist/server.js` (atalho `npm run servidor`), sem Electron.
  Opções: `--porta` (padrão 8790), `--host` (padrão `127.0.0.1`) e
  `--novo-token`.
- Serve a mesma tela (`index.html`, `renderer`, `style.css`). Uma camada no
  navegador implementa a API `window.voz.*` (a mesma do `preload.ts`) com
  `fetch` e WebSocket, para progresso e log.
- Os handlers do `main.ts` passam para um módulo comum, chamado pelo IPC do
  Electron e pelas rotas HTTP. As rotas aceitam os mesmos canais que estão na
  lista permitida.
- Token:
  - `VOZ_TOKEN`, se a variável existir.
  - Senão, gera 32 bytes aleatórios na primeira execução e grava em
    `config/token`, com permissão 0600.
  - `--novo-token` gera outro.
  - Ao subir, o servidor imprime `http://<host>:<porta>/?token=…`.
  - O primeiro acesso troca o token da URL por um cookie HttpOnly e
    SameSite=Strict e limpa a URL.
  - Sem token válido, toda rota responde 401. A comparação do token é em
    tempo constante.
- Áudio gerado: tocar e baixar no navegador.
- Colab: notebook `colab/Voz.ipynb` que instala o Node e as dependências,
  usa o assistente de instalação (o mesmo fluxo de pip e uv, sem janela),
  sobe o servidor e abre um túnel cloudflared. A célula imprime o link com o
  token.

## Não-objetivos
- Várias contas ou acesso de outras pessoas.
- No navegador:
  - colar no app ativo;
  - atalho global;
  - ditado pelo microfone (pode vir numa versão futura).
- HTTPS próprio. Na VPS, usar proxy reverso ou túnel; documentar isso no
  README.

## Antiobjetivos
- Servidor aberto sem token, ou escutando em `0.0.0.0` sem `--host`
  explícito.
- Token exposto em log de acesso ou em URL depois do primeiro acesso.
- Duplicar a lógica do app: o servidor e o Electron usam os mesmos módulos.

## Abordagens
- **Electron com `--servidor`:** exige xvfb e bibliotecas gráficas na VPS e
  no Colab. Descartada.
- **Node puro reusando os módulos (escolhida):** leve e sem duplicação.
- **FastAPI em Python:** duplica a lógica. Descartada.

## Dependência
- Vem depois do assistente de instalação, que precisa de um modo sem janela
  (CLI) para o Colab e a VPS.

## Para o construtor decidir
- Framework HTTP: `node:http` puro ou um mínimo.
- Formato das mensagens no WebSocket.
- Quais diálogos de arquivo viram upload no navegador (escolher WAV de
  referência, arquivo do Common Voice).
