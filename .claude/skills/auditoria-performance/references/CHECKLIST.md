# Checklist de Auditoria de Performance

Lista completa de verificações de performance, do que mais pesa ao que menos pesa. Cada item traz: o que procurar, onde olhar / o que buscar no código, qual Core Web Vital costuma afetar, e como julgar o impacto. É independente de stack: adapte ao projeto (site estático, React/Next, Vue, backend Node/Python/PHP, etc.).

Lembre do princípio: análise estática, só diagnóstico. Para cada item, descreva a correção, não a aplique, e quando fizer sentido sugira medir com Lighthouse/PageSpeed.

## Metas de referência (Core Web Vitals, campo, p75)
- LCP bom até 2,5s · INP bom até 200ms · CLS bom até 0,1 · TTFB bom abaixo de ~200ms.

## Índice
### Frontend
1. Imagens
2. Recursos que bloqueiam renderização
3. Bundle de JavaScript e CSS
4. Code splitting e lazy loading
5. Fontes
6. Cache de assets
7. Compressão
8. Scripts de terceiros
9. CLS (estabilidade visual)
10. LCP (maior conteúdo)
11. INP (resposta à interação)
### Backend
12. Queries N+1
13. Índices e queries lentas
14. Listagens sem paginação
15. Trabalho síncrono pesado no caminho da requisição
16. Cache de servidor
17. Tamanho do payload
18. TTFB e infraestrutura
### Padrão Pessoal
19. Stack do padrão (EF Core, Vue/Vuetify, servidor do front, Python, banco legado, Worker) — inclui as placas de desempenho da Planta v1.3.0

---

## Frontend

## 1. Imagens
Costumam ser o maior peso de uma página.
- Formato: PNG/JPG pesados onde caberia WebP/AVIF. Procure `<img>` e `background-image` apontando para arquivos grandes.
- Dimensão: imagem servida muito maior que o tamanho exibido. Falta de `srcset`/`sizes` para telas diferentes.
- `loading="lazy"` ausente em imagens abaixo da dobra (mas NÃO na imagem de LCP, que deve carregar logo).
- Imagens sem `width`/`height` definidos causam CLS (o layout pula quando a imagem chega).
- Afeta: LCP (imagem do topo) e CLS (sem dimensões). Gravidade: imagem pesada no topo = crítico.

## 2. Recursos que bloqueiam renderização
- CSS e JS no `<head>` sem `async`/`defer` seguram a primeira pintura. Procure `<script>` sem defer/async no head, `<link rel="stylesheet">` grande e não crítico.
- CSS gigante carregado inteiro quando só uma parte é usada no início.
- Afeta: LCP e FCP. Gravidade: alto.

## 3. Bundle de JavaScript e CSS
- Bundle único e grande, carregado todo de uma vez. Leia a config de build e o `package.json`.
- Dependências pesadas que poderiam ser substituídas por algo menor ou nativo (ex.: biblioteca enorme só para uma função, moment.js, lodash inteiro importado).
- Importações que trazem a biblioteca inteira em vez de só o que se usa (`import _ from 'lodash'` vs import pontual).
- Falta de minificação/tree shaking na config de produção.
- Afeta: tempo de carregar e de interagir (INP). Gravidade: bundle enorme = crítico/alto.

## 4. Code splitting e lazy loading
- Rotas e componentes pesados carregados de início em vez de sob demanda. Procure ausência de `import()` dinâmico / `React.lazy` / lazy de rota onde faria sentido.
- Conteúdo abaixo da dobra ou modais/raras telas carregando junto com a página inicial.
- Afeta: carregamento inicial e INP. Gravidade: médio/alto.

## 5. Fontes
- Fontes web bloqueando renderização (sem `font-display: swap`), causando texto invisível no começo.
- Fonte não pré-carregada (`<link rel="preload">`) quando é crítica.
- Muitos pesos/variações carregados sem uso; fonte não subsetada.
- Afeta: LCP (texto) e CLS (troca de fonte). Gravidade: alto se bloqueia render.

## 6. Cache de assets
- Assets estáticos (JS, CSS, imagens, fontes) sem cabeçalhos de cache de longa duração (`Cache-Control: immutable`, hash no nome do arquivo). Procure config do servidor/CDN/host.
- Sem CDN para assets estáticos quando o público é distribuído.
- Afeta: visitas repetidas e TTFB. Gravidade: alto.

## 7. Compressão
- Respostas de texto (HTML, CSS, JS, JSON) sem gzip/Brotli. Procure config do servidor/host.
- Afeta: tamanho transferido, LCP. Gravidade: alto.

## 8. Scripts de terceiros
- Tags de analytics, pixels, chat, mapas carregando de forma síncrona e no início. Procure `<script>` de domínios externos sem defer.
- Muitos terceiros somando peso e bloqueando a thread principal.
- Afeta: INP e carregamento. Gravidade: médio/alto conforme a quantidade.

## 9. CLS (estabilidade visual)
- Imagens e iframes/vídeos sem dimensões reservadas.
- Conteúdo injetado depois (banners, anúncios, avisos) empurrando o resto.
- Fontes que trocam e mudam o tamanho do texto.
- Afeta: CLS. Gravidade: médio/alto se o layout pula bastante.

## 10. LCP (maior conteúdo)
- Identifique o provável elemento de LCP (imagem grande do topo, bloco de texto principal) e veja se ele está otimizado e priorizado.
- Imagem de LCP com lazy loading (erro comum) atrasa o LCP.
- Afeta: LCP. Gravidade: crítico se o elemento principal está pesado/atrasado.

## 11. INP (resposta à interação)
- JavaScript pesado rodando em resposta a clique/digitação, travando a interface (long tasks).
- Renderizações desnecessárias, listas grandes sem virtualização.
- Trabalho que poderia ser adiado, dividido ou movido para fora da thread principal.
- Afeta: INP. Gravidade: médio/alto se a interação trava de forma perceptível.

---

## Backend

## 12. Queries N+1
- Loop que faz uma query por item em vez de uma query só. Procure consultas dentro de laços, ou ORM sem eager loading. Clássico em listagens.
- Afeta: TTFB e tempo de resposta. Gravidade: crítico em página principal.

## 13. Índices e queries lentas
- Consultas filtrando/ordenando por colunas sem índice; `SELECT *` trazendo colunas demais; joins pesados.
- Chave estrangeira sem índice: o PostgreSQL só cria índice sozinho na chave primária e em `UNIQUE` (o EF Core cria o da chave estrangeira por convenção; SQL escrito à mão e migration do Supabase, não).
- Função sobre a coluna no filtro (`date(coluna)`, `lower(coluna)`, conversão de tipo): o índice da coluna deixa de servir. O certo é comparar a coluna crua com um intervalo.
- Contagem usada só para saber se existe (`count(*) > 0`) em vez de `EXISTS`.
- Paginação por `OFFSET` alto em tabela grande: o banco lê e descarta todas as linhas puladas. O certo é paginar por cursor (keyset).
- Afeta: TTFB. Gravidade: alto. (A skill de auditoria de segurança e esta podem se sobrepor em DB; foque no custo aqui.)

## 14. Listagens sem paginação
- Endpoints que retornam todos os registros de uma vez (cresce sem limite). Procure consultas de listagem sem `limit`/paginação.
- Afeta: TTFB, payload, memória. Gravidade: alto.

## 15. Trabalho síncrono pesado no caminho da requisição
- Processamento de imagem, geração de PDF, chamadas externas em série, e-mail enviado de forma bloqueante dentro do request. Deveria ir para fila/processo assíncrono.
- Afeta: TTFB. Gravidade: alto.

## 16. Cache de servidor
- Respostas caras recalculadas a cada requisição quando poderiam ser cacheadas (resultado de query, página, fragmento). Ausência de qualquer camada de cache.
- Afeta: TTFB. Gravidade: médio/alto.

## 17. Tamanho do payload
- API devolvendo muito mais dado do que a tela usa (over-fetching), JSON gigante, sem compressão.
- Afeta: transferência, LCP. Gravidade: médio.

## 18. TTFB e infraestrutura
- Servidor distante do público sem CDN; cold start em serverless; ausência de SSG/cache de página onde caberia.
- Afeta: TTFB e LCP. Gravidade: conforme o caso.

---

## Padrão Pessoal

## 19. Stack do padrão (Modelos_Apps_Pessoal)
**EF Core / .NET (Setores A e C)**
- Consultas de leitura sem `AsNoTracking()` (ou `AsNoTrackingWithIdentityResolution`) em listagens e relatórios.
- `Include` em cascata trazendo grafos inteiros quando a tela usa poucos campos. O certo é projetar com `Select` para um DTO.
- Lazy loading de navegações ligado (proxies) gerando N+1 escondido.
- `ToList()` antes do `Where`/`Skip`/`Take` (filtra em memória em vez de no banco).
- Listagem sem paginação no servidor; o padrão espera `Skip/Take` (ou keyset) e total separado.
- Chamada a serviço externo dentro de laço (uma chamada por item) ou em série quando poderia ser em lote.
- `SaveChanges` chamado mais de uma vez por caso de uso (além de ferir o padrão, multiplica round-trips).
- Endpoint de listagem sem tamanho máximo de página (aceita `pageSize=100000`) ou sem total separado.
- Coluna usada em filtro, ordenação ou junção de listagem sem índice na migration correspondente (`HasIndex`).
- `DbContext` registrado como singleton, guardado em campo estático ou usado em paralelo (`Task.WhenAll` com o mesmo contexto); `SqlConnection`/`NpgsqlConnection` aberta à mão fora do EF.
- `HttpClient` criado com `new` a cada chamada, ou cliente tipado sem timeout explícito (LDAP, Laboratório de Dados, APIs externas).
- PDF, planilha, relatório demorado, lote em outro sistema ou e-mail gerado dentro do controller em vez de ir para o `Produto.Worker`.
- Função sobre a coluna dentro do `Where` (`x.Data.Date == dia`, `x.Nome.ToLower() == ...`, conversão de tipo) em vez de intervalo sobre a coluna crua; `Count() > 0` ou `Count() == 0` no lugar de `Any()`; `Skip` alto em tabela grande onde caberia keyset.
- Índice criado em tabela grande de produção sem `CREATE INDEX CONCURRENTLY` (PostgreSQL): trava a escrita durante a criação.
- Gravidade: N+1 ou listagem sem paginação em tela principal = crítico/alto; chamada externa sem timeout = alto (uma lentidão do outro lado trava todas as threads da API).

**Supabase (Setor C — só se o projeto usa)**
- Chave estrangeira e coluna usada em policy de RLS (`user_id`, `org_id`) sem índice: a policy roda em toda linha lida.
- Consulta do cliente dentro de laço (uma chamada por item) em vez de uma só com `in` ou relação embutida no `select`; `select('*')` trazendo colunas que a tela não usa; consulta sem `limit`/`range`.
- Paginação com `range` de deslocamento alto em tabela grande onde caberia cursor.
- Assinatura *Realtime* na tabela inteira, sem filtro, ou que não é encerrada ao sair da tela.
- Policy de RLS que chama `auth.uid()` por linha sem estar embrulhada em `(select auth.uid())`.
- Gravidade: policy lenta ou N+1 em tela principal = alto; em plano cobrado por uso, laço e *Realtime* aberto também pesam na fatura.

**Banco legado (Setor C)**
- Consulta a tabela legada sem filtro, sem índice conhecido ou trazendo a tabela inteira para memória. Leitura do legado concorre com o sistema dono: impacto vai além da aplicação.
- Gravidade: alto.

**Front-end Vue 3 + Vite + Vuetify (Setor B)**
- Vuetify importado inteiro (`import * as components`) em vez de tree-shaking automático via `vite-plugin-vuetify`.
- Rotas dos `src/modules/<feature>/` sem lazy (`component: () => import(...)`), tudo no bundle inicial.
- `v-data-table` carregando milhares de linhas no cliente em vez de `v-data-table-server` com paginação na API.
- Composable buscando o mesmo recurso várias vezes por tela (sem reaproveitar o estado do `useRecurso()`), ou watchers profundos (`deep: true`) em listas grandes.
- Pinia guardando listas grandes vindas do servidor (o padrão manda dados do servidor no composable, descartáveis).
- Campo de busca, `v-autocomplete` ou select ligado à API consultando a cada tecla, sem *debounce* (~300 ms).
- Botão de gravar que continua habilitado durante a requisição (clique duplo grava duas vezes); composable sem `AbortController` deixando leituras pendentes ao trocar de tela.
- Tela que mostra área vazia no primeiro carregamento em vez de `v-skeleton-loader`; lista longa já no cliente sem `v-virtual-scroll` (achado médio/baixo).
- Fontes ou ícones carregados de CDN externa (`fonts.googleapis.com`, `cdn.jsdelivr.net/npm/@mdi/font`) em vez do pacote npm: lento e quebra sem internet.
- Gravidade: bundle inicial com todas as rotas = alto; tabela grande no cliente = alto; busca sem debounce em tabela grande = médio/alto.

**Servidor do front e entrega (Setor G)**
- `nginx.conf` (ou servidor equivalente) do container do front sem `gzip`/Brotli para HTML, CSS, JS e JSON.
- `assets/` com hash no nome sem `Cache-Control: public, max-age=31536000, immutable`, ou `index.html` cacheado (sem `no-cache`): o usuário fica preso na versão antiga após o deploy.
- Gravidade: sem compressão = alto; `index.html` cacheado = alto (problema de entrega, não só de velocidade).

**Laboratório de Dados Python (Setor D)**
- Pandas/Polars carregando tabela inteira (`read_sql` sem `chunksize`, `pl.read_database` sem filtro) em vez de lote/streaming (Polars lazy).
- Processamento pesado (relatório, ETL) dentro da rota FastAPI de forma síncrona; deveria ir para `app/jobs/` ou tarefa em segundo plano.
- Laço Python linha a linha (`iterrows`, `apply` com função Python) onde caberia operação vetorizada.
- `httpx`/`requests` sem `timeout=` explícito; `create_engine` chamado por requisição em vez de um `engine` único por processo.
- Gravidade: alto em rota chamada pela aplicação.

**Worker e jobs (Setores A e D)**
- Job com `PeriodicTimer`/APScheduler sem lock distribuído rodando em cada réplica (trabalho duplicado).
- Job que reprocessa tudo a cada execução em vez de trabalhar de forma incremental (marca d'água por data/ID).
- Gravidade: médio/alto conforme o volume.

---

Ao final, consolide tudo no template do relatório (ver SKILL.md), do maior impacto ao menor, indique o que vale medir com Lighthouse/PageSpeed, e devolva a decisão ao usuário. Não otimize nada.
