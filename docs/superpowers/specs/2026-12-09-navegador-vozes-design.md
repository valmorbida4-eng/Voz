# Navegador de vozes do Common Voice — design

Aprovado pelo usuário em 2026-12-09.

## Por quê
O usuário baixou o Common Voice pt-BR (`C:\higgs\vozes\1784654835483-pt-BR.tar.gz`, ~5.000 trechos mp3 + `train.tsv`) e quer:
(b) nomes legíveis nas vozes extras; (c) escolher novas vozes desse arquivo dentro do Voz.

## Objetivos
- Botão "Mais vozes…" na aba Falar abre um navegador: filtros sexo / sotaque / idade, uma linha por pessoa (nº de trechos, ▶ ouvir, Adicionar).
- Adicionar junta 2–4 trechos da mesma pessoa até ~10 s, decodifica o mp3 **dentro do Voz** (sem ffmpeg), grava `extras/ref-cv-<id>.wav` + `.txt` (transcrições concatenadas) + `.json` `{ "label": "Mulher · carioca 2", "client_id", "gender", "accent", "age" }`.
- Nome renomeável; lixeira remove só extras (padrão/alternativa intocadas).
- Vozes atuais: `listVoices` usa `label` do `.json` quando houver; senão o nome do arquivo, como hoje.

## Não-objetivos
Baixar dados da Mozilla; outros idiomas; editar/cortar áudio manualmente.

## Decisões
- Origem: arquivo local, caminho em Configurações (`commonVoiceArchive`, padrão Windows = o tar.gz acima se existir).
- Primeira abertura: extrai o arquivo uma vez para `userData/commonvoice/` (tar via `System32\tar.exe` no Windows, `tar` no Linux) e monta índice JSON a partir do `train.tsv` (agrupa por `client_id`; campos `gender`, `accents`, `age`, `path`, `sentence`).
- Decodificação: no renderer com Web Audio (`decodeAudioData` + `OfflineAudioContext` para mono 24 kHz), WAV PCM16 gerado em JS e enviado ao main por IPC novo; o main valida caminho/nome e grava em `extras`.
- Escolha de trechos: os mais longos primeiro, até ≥10 s (máx. 4); pausa de 0,3 s entre eles.
- Rótulo padrão: `Homem|Mulher|Pessoa · <sotaque ou "sem sotaque">` + número sequencial se repetido.
- Novos canais IPC entram na allowlist de `src/preload.ts`.

## Fica com quem implementar
Layout exato da janela (usar `<dialog>`), mensagens de erro, testes de parsing do TSV e do rótulo.
