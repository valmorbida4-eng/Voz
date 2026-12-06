---
name: auditoria-performance
description: Faz uma auditoria de performance de um site ou aplicação (com itens específicos do Padrão Pessoal Modelos_Apps_Pessoal: Vue 3 + Vite + Vuetify, .NET 10 + EF Core, Python com Pandas/Polars) e gera um relatório do que está deixando o projeto lento, classificado por impacto, com a correção recomendada de cada ponto e a relação com os Core Web Vitals. Só diagnostica: nunca altera nada, e o usuário decide o que corrigir. Use sempre que o usuário pedir para deixar o site mais rápido, otimizar performance, melhorar o tempo de carregamento, reduzir o bundle, checar imagens, lazy loading ou cache, falar de LCP, INP, CLS ou PageSpeed, ou perguntar "por que meu site tá lento?", mesmo que não diga a palavra "auditoria".
allowed-tools: Read, Grep, Glob
---

# Auditoria de Performance

Inspeciona um projeto e entrega um relatório do que está pesando na performance, do ponto de maior impacto ao de menor, com a correção recomendada de cada um e como ele se relaciona com os Core Web Vitals. Quem decide o que corrigir é o usuário.

## Princípio: diagnosticar, nunca alterar

Esta skill **só inspeciona e relata**. Não otimiza, não troca imagem, não mexe em config, não aplica nada. Para isso ela usa apenas ferramentas de leitura (`Read`, `Grep`, `Glob`, liberadas em `allowed-tools`). O motivo: muitas "otimizações" têm trade-off (ex.: lazy loading no lugar errado piora a experiência), e o usuário precisa decidir o que vale para o caso dele.

Esta é uma análise **estática**: lê código, configuração e dependências para apontar as causas prováveis de lentidão. Ela não roda o projeto nem mede os números reais (isso depende de ferramenta de campo como PageSpeed/Lighthouse). Por isso, fala em "causa provável" e direciona o usuário a medir quando fizer sentido.

## Fluxo

1. **Entenda o alvo.** É frontend, backend ou os dois? Qual a stack? É site renderizado, SPA, API? Detecte primeiro (leia `package.json`, `vite.config.*`, `*.csproj`, `pyproject.toml`, configs de build, estrutura). No padrão Cotriguaçu as aplicações são **internas** (SPA Vue atrás de login): o foco é a resposta da API, o tamanho do bundle e a fluidez das telas (INP), mais do que o primeiro carregamento público.
2. **Leia `references/CHECKLIST.md`**, que tem a lista completa de verificações de frontend e backend e o que procurar em cada uma. A **seção 19** traz os itens da stack do padrão (EF Core, Vuetify, servidor do front, Python, banco legado, Worker). Desde a Planta v1.3.0, paginação no banco, leitura enxuta (`AsNoTracking` + `Select`), índice na migration, timeout em chamada externa, trabalho pesado no Worker, rotas sob demanda, `v-data-table-server`, debounce, um pedido por vez e compressão/cache do front são **placas 🔵 Obrigatório**: o achado cita a placa descumprida.
3. **Audite** olhando imagens, recursos que bloqueiam renderização, bundle, fontes, cache, lazy loading, e no backend as queries e o caminho da requisição.
4. **Para cada achado**, levante: onde está, qual o problema, por que importa (e qual Core Web Vital afeta, quando for o caso), a correção recomendada (descrita, não aplicada) e o esforço.
5. **Apresente o relatório** na conversa, no template abaixo, do maior impacto ao menor.
6. **Pare.** Mostre o resumo e o plano priorizado e pergunte o que o usuário quer atacar primeiro. Não otimize nada.

## Core Web Vitals (as metas de referência)

Use estas metas (medidas no campo, no percentil 75) como norte ao explicar o impacto:
- **LCP** (maior elemento visível) — bom até **2,5s**.
- **INP** (resposta à interação) — bom até **200ms**. (Substituiu o antigo FID.)
- **CLS** (estabilidade visual, layout que "pula") — bom até **0,1**.
- **TTFB** (tempo até o primeiro byte) — bom abaixo de ~200ms; influencia o LCP.

A auditoria estática não mede esses números; ela aponta as causas prováveis (ex.: "imagem gigante no topo tende a piorar o LCP") e sugere medir com Lighthouse/PageSpeed.

## O que auditar (resumo)

A `references/CHECKLIST.md` detalha cada ponto. Em resumo: **frontend** — imagens (formato, tamanho, lazy, dimensões para evitar CLS); recursos que bloqueiam renderização; tamanho do bundle e code splitting; fontes; lazy loading; cache de assets; compressão; scripts de terceiros; causas de CLS; elemento de LCP; trabalho pesado de JS que afeta INP. **Backend** — queries N+1, falta de índice, listagens sem paginação, trabalho síncrono pesado no caminho da requisição, ausência de cache, payload grande, fatores de TTFB.

## Como classificar o impacto

Classifique pelo efeito real na velocidade percebida:

- 🔴 **Crítico** — pesa muito no que o usuário sente (imagem de vários MB no topo, bundle enorme carregado de uma vez, query N+1 numa página principal). Resolve primeiro.
- 🟠 **Alto** — impacto claro (sem cache em assets, fontes bloqueando render, sem compressão, listagem sem paginação).
- 🟡 **Médio** — melhora perceptível em cenário específico (lazy loading faltando abaixo da dobra, script de terceiro não adiado).
- ⚪ **Baixo** — refinamento, ganho pequeno.

Na dúvida, marque como "verificar / medir" em vez de afirmar.

## Formato do relatório

Use sempre este template, apresentado na conversa:

```
# Relatório de Performance · [nome do projeto]
stack: [detectada] · escopo: [o que foi auditado]

## Resumo
- Nota geral: [A a F] · [uma frase sobre o estado de performance]
- Encontrados: [X críticos] · [Y altos] · [Z médios] · [W baixos]

## Achados (do maior impacto para o menor)

### 🔴 [Impacto] Título curto do problema
- Onde: [arquivo / componente / rota / config]
- O problema: [o que está pesando, em uma frase]
- Por que importa: [efeito na velocidade, e qual Core Web Vital afeta se for o caso]
- Como corrigir: [o caminho para resolver, descrito, não aplicado]
- Esforço: [baixo / médio / alto]

(repita para cada achado)

## Plano sugerido (você escolhe)
- Atacar agora: [os críticos]
- Em seguida: [os altos]
- Quando der: [médios e baixos]

## Medir depois
[o que vale confirmar com Lighthouse/PageSpeed, já que esta é uma análise estática; no back-end, com o log de SQL do EF Core e o tempo de resposta por rota]

_Auditoria de performance · Padrão Modelos_Apps_Pessoal (base: Pack de Skills Hora de Codar)_
```

Ao terminar, diga ao usuário: "Me fala qual item você quer atacar primeiro e a gente resolve um de cada vez. Não vou mexer em nada sem você escolher." Se o usuário pedir para guardar o relatório, ele vai para `docs/auditorias/AAAA-MM-DD-performance.md` (só depois do pedido).

## Portão do padrão

Faz parte do **Portão 1** dos Critérios de Aceite da Planta, junto com a `auditoria-seguranca`. Achados de performance **não bloqueiam** o merge sozinhos: os 🔴 Críticos viram issue com prazo antes da liberação para usuários (Portão 2).

No relatório, lembre o **teste de estrada ruim** exigido no Portão 2: abrir as telas principais com rede *Slow 4G* e CPU 4× mais lenta no DevTools. Esta skill não executa o teste (é análise estática); só indica quais telas merecem ser testadas primeiro.

## Exemplo de achado

### 🔴 [Crítico] Imagem do topo sem otimização
- Onde: `src/components/Hero.jsx` (`<img src="/banner.png">`, arquivo de 4,2 MB).
- O problema: a imagem principal da primeira tela é um PNG pesado, em tamanho muito maior que o exibido, sem formato moderno.
- Por que importa: ela costuma ser o elemento de LCP. Uma imagem de vários MB no topo atrasa diretamente o "site carregou" que o usuário sente, e estoura a meta de 2,5s.
- Como corrigir: converter para WebP/AVIF, redimensionar para o tamanho real de exibição, servir tamanhos responsivos (`srcset`) e considerar `priority`/preload por ser o LCP.
- Esforço: baixo.

## Limites (o que esta skill nunca faz)

- Não otimiza, não converte imagem, não muda config nem código. Só aponta.
- Não roda o projeto nem mede os números reais; é análise estática e direciona a medir quando preciso.
- Termina sempre no relatório, devolvendo a decisão para o usuário.
