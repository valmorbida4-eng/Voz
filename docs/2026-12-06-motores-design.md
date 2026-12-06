# Voz 0.2.0: vários motores de fala

## Por quê

O Higgs é rápido na GPU, mas o usuário escolheu a voz do Chatterbox (clonagem) depois de comparar. Nesta máquina a GPU é AMD e o PyTorch roda só na CPU, onde Chatterbox e Qwen3-TTS são lentos (RTF 6 a 7) mas não disputam a GPU com o llama-server.

## Objetivos

- Seletor **Motor**: Chatterbox (padrão quando instalado), Higgs, Qwen3-TTS 0.6B Base, Kokoro (só se instalado).
- Vozes: padrão, alternativa, extras de `<pasta das vozes>/extras/ref-cv-*.wav` (transcrição no `.txt` de mesmo nome) e "Outro WAV…". Chatterbox também oferece "Voz própria do modelo" (sem referência). Kokoro usa vozes prontas próprias.
- A Voz **não controla o launcher**: a geração só gera. A integração de controle (painel/selo, `LauncherClient`, token, endereço da API, executável do launcher e o diálogo de fechá-lo) foi removida; sobram apenas os argumentos de linha de comando `--engine`/`--model`, com o aviso **"Aberto pelo launcher: …"** na tela. Config antiga com campos do launcher (`launcherExe`, `apiUrl`, `token`, `tokenFile`) carrega sem erro, ignorando os extras. Se houver geração em andamento, ela é cancelada antes de fechar.
- **Aviso de memória:** a leitura de RAM (`os.totalmem`/`os.freemem`) e de VRAM (registro + contador de GPU no Windows; sysfs no Linux) é falha-segura — sem dado, o recurso fica desconhecido e nunca bloqueia. Ao marcar um motor (e ao abrir), a Voz compara a memória livre com a necessidade estimada dos motores marcados (Chatterbox/Qwen ~4 GB de RAM; Kokoro ~1 GB; Higgs ~3,5 GB de VRAM + 1 GB de RAM) e mostra só uma faixa de atenção quando falta; gerar continua liberado.
- (Substituído) Serviços do launcher parados antes de gerar, por motor, configuráveis (Higgs → principal + revisor; motores de CPU → decisor), religados ao fim conforme a escolha; e, antes disso, a tela "Depois de gerar" / "Parar antes de gerar".
- Fila, cache por trecho, pausa entre parágrafos, progresso, cancelar, player: iguais, para todos os motores.
- Versão 0.2.0 (MINOR). Sem release sem pedido do usuário.

## Não objetivos

- Vozes prontas ou criadas por descrição do Qwen; instalação automática de Python/pacotes; GPU para PyTorch.

## Restrições

- Python configurável (padrão Windows `C:\tts-teste\venv\Scripts\python.exe`; Linux vazio). Chatterbox: `ChatterboxMultilingualTTS.from_pretrained(device='cpu')`, `generate(texto, language_id='pt', audio_prompt_path=wav|None)`, `m.sr`. Qwen: `Qwen3TTSModel.from_pretrained('Qwen/Qwen3-TTS-12Hz-0.6B-Base', device_map='cpu', dtype=torch.float32)`, `generate_voice_clone(text, language='Portuguese', ref_audio, ref_text=...)`; sem transcrição usa `x_vector_only_mode=True`. Kokoro: `KPipeline(lang_code='p')`, voz `pf_dora`.
- Detecção de motores: o Python importa cada pacote (`importlib.util.find_spec`) e responde quais existem; motor ausente aparece desabilitado com a razão.
- Cancelar encerra a árvore do processo Python (mesmo `killChild`). Caminhos só por diálogo nativo; nada de shell.

## Abordagens

1. **Worker Python persistente por stdio (escolhida):** `python/voz_worker.py`, empacotado em `extraResources`, recebe JSON por linha (`load`, `say`, `quit`) e responde JSON por linha. Modelo carregado uma vez; liberado após 10 min ociosos. Sem porta aberta.
2. Servidor HTTP local: descartado (porta e token a mais, mesmo ganho).
3. Script por trecho: descartado (recarregar custa 20 a 30 s por frase).

## Desenho

- `src/engines.ts`: tipo `EngineId = 'chatterbox'|'higgs'|'qwen'|'kokoro'`, metadados (recurso gpu/cpu, clona?, voz própria?) e funções puras de escolha de voz/ref_text.
- `src/py_worker.ts`: `PyWorker` (inicia, envia comando, recebe resposta, timeout ocioso, `kill`).
- `src/runner.ts`: gera cada trecho por uma interface `Synth { say(text, ref, refText, out): Promise<{rtf}> }`; Higgs e PyWorker implementam. Chave do cache inclui o motor.
- `src/resources.ts`: leitura falha-segura de RAM/VRAM e o aviso de memória por motor (`checkResources`).
- `src/args.ts`: nível de linha de comando (`--engine`/`--model`) do contrato com o launcher.
- Configurações: Python. Tela: motores (caixas de marcar), vozes por motor e o aviso de memória (RAM/VRAM).

## Deixado ao construtor

Nomes internos, texto exato das mensagens, estilos.
