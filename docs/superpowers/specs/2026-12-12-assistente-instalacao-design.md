# Assistente de instalação dos motores — design

## Intenção
Uma pessoa comum precisa conseguir gerar fala sem usar o terminal. Hoje o
Kokoro, o Chatterbox e o Qwen3-TTS exigem um venv Python montado à mão, e o
Higgs exige compilar o HiggsTTS.cpp. O ditado e a transcrição já vêm prontos
desde a v0.4.2.

## Objetivos
- Janela "Preparar motores", aberta na primeira execução e pelo botão
  "Instalar motores…" nas Configurações.
- Uma linha por motor com o estado (pronto, faltando ou instalando), o que
  falta e o tamanho estimado. O estado reaproveita a checagem de
  disponibilidade que já existe em `src/engines.ts`.
- Motores Python:
  - O Voz baixa o `uv`, que baixa um Python gerenciado e cria o venv em
    `userData/python-env`.
  - O venv instala os pacotes de cada motor marcado.
  - Depois da instalação, o assistente confere se a versão do numpy mudou.
- Pesos dos modelos (HuggingFace) baixados na instalação, para o primeiro uso
  não travar.
- Antes de cada download, o assistente mostra o nome, a origem e o tamanho e
  pede a confirmação do usuário. Isso vale para o uv, o Python, os pacotes
  pip, os pesos e os binários.
- Durante a instalação, barra de progresso e log ao vivo. No fim, cada motor
  é testado gerando uma frase curta. Se o teste passar, o campo do Python nas
  Configurações passa a apontar para o venv novo.
- Higgs:
  - Se houver release pública com binário, o assistente o baixa.
  - Senão, mostra os passos, os links e campos para indicar o `higgs_cli`, o
    `.gguf` e o tokenizador.
- README: a seção Transcrever deixa de mandar compilar o whisper.cpp.

## Não-objetivos
- Não embutir o Python no instalador do Voz.
- Não compilar o HiggsTTS.cpp dentro do app.
- Não mudar o ditado nem a transcrição.

## Antiobjetivos
- Nenhum download sem confirmação.
- O assistente não apaga nem sobrescreve um venv configurado pelo usuário,
  como `C:\tts-teste\venv`. Só troca o caminho depois que o teste do motor
  passar.

## Abordagens
- **uv com Python gerenciado (escolhida):** um único binário pequeno,
  instala rápido e não depende de Python no sistema.
- **Python embeddable mais pip:** funciona só no Windows, exige ajustes
  manuais (`._pth`, get-pip) e é mais frágil.
- **Exigir Python instalado no sistema:** é o maior obstáculo para o
  usuário comum.

## Aberto
- O repositório `valmorbida4-eng/HiggsTTS.cpp` não é público. Até que seja,
  o Higgs fica só com o guia.

## Para o construtor decidir
- Versões exatas dos pacotes por motor (partir do README).
- Formato do log e onde ele é salvo.
- Linux: mesmo fluxo, usando o `uv` de Linux.
