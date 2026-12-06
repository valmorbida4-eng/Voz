# Checklist de Auditoria de Segurança

Lista completa de verificações, organizada pelo OWASP Top 10:2025 mais alguns pontos transversais e as regras do Padrão Pessoal (seção 13). Cada item traz: o que procurar, onde olhar / o que buscar no código, e como julgar a gravidade. É independente de framework: os exemplos cobrem várias stacks, adapte ao projeto auditado.

Lembre do princípio: aqui só se diagnostica. Para cada item encontrado, descreva a correção, não a aplique.

## Índice
1. Segredos e credenciais no código (transversal)
2. A01 Controle de Acesso Quebrado (inclui SSRF)
3. A02 Configuração Insegura
4. A03 Falhas na Cadeia de Suprimentos (dependências)
5. A04 Falhas Criptográficas
6. A05 Injeção
7. A06 Design Inseguro
8. A07 Falhas de Autenticação
9. A08 Falhas de Integridade de Software e Dados
10. A09 Falhas de Log e Monitoramento
11. A10 Mau Tratamento de Condições Excepcionais
12. Pontos extras (CSRF, upload, rate limiting)
13. Regras do Padrão Pessoal (Modelos_Apps_Pessoal)

---

## 1. Segredos e credenciais no código
A brecha mais comum e a mais fácil de evitar. Trate qualquer segredo real exposto como CRÍTICO.
- Procure chaves, senhas e tokens escritos direto no código: busque por `api_key`, `secret`, `password`, `token`, `sk_live`, `AKIA` (AWS), `Bearer `, strings longas em base64/hex.
- Verifique se há `.env` versionado (deveria estar no `.gitignore`); confira o histórico do Git, não só o estado atual.
- No frontend: qualquer segredo que chega ao bundle do navegador é público. Variáveis expostas ao cliente (ex.: prefixo `NEXT_PUBLIC_`, `VITE_`, `REACT_APP_`) não podem conter segredo de verdade.
- Credenciais de banco, de serviço de e-mail, de pagamento e de nuvem hardcoded.
- Gravidade: segredo de produção exposto = crítico; de ambiente de teste/local = médio.

## 2. A01 Controle de Acesso Quebrado
A falha número um do OWASP. Silenciosa: o código "funciona", mas acessa-se o que não deveria.
- **IDOR**: o recurso é buscado por um id vindo da requisição sem checar se pertence ao usuário logado? Ex.: `GET /pedidos/:id` que não filtra por dono. Procure handlers que recebem id e consultam o banco direto.
- **Autorização ausente em rotas**: rotas administrativas ou sensíveis sem middleware de permissão. Procure rotas de escrita/admin e confira se há verificação de papel/permissão antes da ação.
- **Escalonamento de privilégio**: o papel do usuário (`role`, `isAdmin`) vem do cliente em vez de ser validado no servidor.
- **SSRF**: o servidor faz requisição para uma URL fornecida pelo usuário sem validar o destino (permite alcançar serviços internos, metadados de nuvem). Procure `fetch`/`requests`/`axios` usando valor vindo da entrada.
- **Path traversal de autorização**: arquivos ou rotas acessíveis por manipulação de caminho.
- Gravidade: acesso a dado sensível de outro usuário = crítico; rota administrativa exposta = crítico/alto.

## 3. A02 Configuração Insegura
- **Cabeçalhos de segurança ausentes**: sem `Content-Security-Policy`, `Strict-Transport-Security` (HSTS), `X-Content-Type-Options: nosniff`, `X-Frame-Options`/CSP frame-ancestors. Procure onde os headers são configurados (middleware, config do servidor, `next.config`, helmet).
- **CORS permissivo**: `Access-Control-Allow-Origin: *` combinado com credenciais, ou refletindo qualquer origem. Procure config de CORS.
- **Modo debug em produção**: `DEBUG=true`, stack traces ligadas, painel de debug exposto.
- **Credenciais ou rotas padrão**: usuário admin padrão, endpoints de exemplo, painéis abertos.
- **Cookies inseguros**: faltando `HttpOnly`, `Secure`, `SameSite`. Procure onde cookies/sessão são definidos.
- **Diretórios ou arquivos sensíveis servidos**: `.git`, `.env`, backups, listagem de diretório ligada.
- Gravidade: depende da exposição; CORS aberto com credenciais ou debug em produção = alto.

## 4. A03 Falhas na Cadeia de Suprimentos
- Dependências desatualizadas com vulnerabilidade conhecida. Leia `package.json`/`package-lock.json`, `requirements.txt`/`poetry.lock`, `go.mod`, `composer.json` e compare versões com as conhecidas como vulneráveis.
- Bibliotecas abandonadas (sem manutenção há anos) ou com poucos mantenedores.
- Dependências que não deveriam estar ali (pacote suspeito, typosquatting: nome quase igual a um popular).
- Ausência de lockfile (versões não fixadas, build não reprodutível).
- Scripts de instalação de dependências executando código arbitrário.
- Gravidade: vulnerabilidade conhecida explorável em pacote usado em produção = alto/crítico.

## 5. A04 Falhas Criptográficas
- **Senhas sem hash forte**: senhas em texto puro, ou com MD5/SHA1. O certo é bcrypt, scrypt ou argon2. Procure onde a senha é salva.
- **Segredo de assinatura fraco ou fixo**: chave de JWT/sessão curta, previsível ou commitada.
- **Tráfego sem HTTPS**: links `http://`, cookies sem `Secure`, ausência de redirecionamento para HTTPS.
- **Criptografia caseira** ou algoritmos fracos (DES, ECB, RC4) em vez de bibliotecas consagradas.
- **Dados sensíveis sem criptografia em repouso** quando o caso exige (dado pessoal, financeiro, de saúde).
- Gravidade: senha sem hash forte ou tráfego sensível sem HTTPS = alto/crítico.

## 6. A05 Injeção
Toda entrada do usuário (query string, body, parâmetros, cabeçalhos, upload) que chega sem validação ou escape pode virar injeção.
- **SQL/NoSQL injection**: query montada por concatenação de string com entrada do usuário. Procure `SELECT ... + variavel`, template strings em queries, `$where` em Mongo. O certo são queries parametrizadas / prepared statements.
- **XSS**: conteúdo do usuário renderizado sem escape. Procure `innerHTML`, `dangerouslySetInnerHTML`, `v-html`, `|safe`, interpolação direta em HTML.
- **Command injection**: entrada usada em `exec`, `system`, `child_process`, `os.system`, `subprocess` com shell.
- **Path traversal**: entrada usada para montar caminho de arquivo (`../../etc/passwd`).
- **Template / SSTI**: entrada interpolada em template de servidor.
- Gravidade: injeção explorável = crítico.

## 7. A06 Design Inseguro
Falhas que vêm da arquitetura, não de um bug pontual.
- Falta de defesa em profundidade (uma única barreira protegendo algo crítico).
- Fluxos sensíveis (recuperação de senha, troca de e-mail, pagamento) sem etapas de verificação.
- Ausência de limites de negócio (ex.: comprar quantidade negativa, sacar mais que o saldo) por confiar só no frontend.
- Confiança em validação só do lado do cliente.
- Gravidade: conforme o impacto do fluxo afetado.

## 8. A07 Falhas de Autenticação
- Sem proteção contra força bruta no login (sem rate limit, sem bloqueio progressivo).
- Token/sessão sem expiração, ou não invalidado no logout / na troca de senha.
- Política de senha inexistente; permite senhas triviais.
- Recuperação de senha insegura (token previsível, sem expiração).
- Sessão transmitida ou armazenada de forma insegura.
- Falta de MFA em contexto que pede.
- Gravidade: login sem proteção a força bruta = alto; sessão eterna = médio/alto.

## 9. A08 Falhas de Integridade de Software e Dados
- **Deserialização insegura** de dados não confiáveis (`pickle`, `unserialize`, `yaml.load` sem safe).
- Atualizações ou plugins carregados sem verificação de assinatura/origem.
- Pipeline de CI/CD que executa código de fontes não confiáveis ou com segredos expostos.
- Confiança em dados vindos do cliente para decisões de integridade (preço, total, permissão calculados no front).
- Gravidade: deserialização insegura explorável = crítico.

## 10. A09 Falhas de Log e Monitoramento
- **Dado sensível em log**: senha, token, cartão, dado pessoal sendo gravado. Procure `console.log`/`logger` perto de credenciais.
- Eventos de segurança (login falho, acesso negado, erro crítico) sem nenhum registro, impossibilitando detecção.
- Logs sem proteção (acessíveis publicamente).
- Gravidade: vazamento de credencial em log = alto; ausência de log de segurança = médio.

## 11. A10 Mau Tratamento de Condições Excepcionais
- **Erro detalhado exposto ao usuário**: stack trace, query, caminho de arquivo, versão de framework na resposta de erro. Ajuda o atacante a mapear o sistema.
- **Fail-open**: em caso de erro, o sistema libera em vez de negar (ex.: falha na checagem de permissão que cai no `else` permitindo).
- Exceções engolidas silenciosamente, escondendo falhas de segurança.
- Gravidade: fail-open em verificação de acesso = alto; vazamento de stack trace = médio.

## 12. Pontos extras
- **CSRF**: ações que mudam estado (formulários, endpoints de escrita) sem token anti-CSRF ou checagem de origem, em apps com sessão por cookie.
- **Upload de arquivo**: sem validar tipo e tamanho, ou servindo o arquivo enviado de um jeito que permita executar código; nome de arquivo não sanitizado.
- **Rate limiting**: endpoints sensíveis (login, recuperação, envio de e-mail/SMS, APIs caras) sem limite de abuso.
- **Open redirect**: redirecionamento para URL vinda da entrada sem validação.
- **Informação sensível em mensagens** (enumeração de usuário: "e-mail não existe" vs "senha errada").

## 13. Regras do Padrão Pessoal (Modelos_Apps_Pessoal)
Obrigatória em todo projeto do padrão. Cada item cita o setor da Planta. Descumprimento de regra 🔴 PROIBIDO da Planta é no mínimo **Alto**.

**Acesso (Setor F)**
- Todo endpoint .NET tem `[Permissao("perfil")]` e toda rota FastAPI tem a dependência `exige_perfil("perfil")`. Liste os controllers e routers e aponte qualquer rota sem declaração (inclusive `[AllowAnonymous]` sem justificativa). Rota de escrita sem perfil = crítico.
- Usuários locais (tela **Usuários**, só Admin): senha em hash Argon2id/BCrypt (texto, MD5/SHA = alto), mínimo de 10 caracteres, troca da senha provisória no primeiro acesso, bloqueio após falhas e auditoria. Perfil `admin` aceito no cadastro local, ou só escondido na tela sem checagem no servidor = crítico.
- Admin fixo: senha só na variável de ambiente `ADMIN_PASSWORD` (Environment do GitHub ou Stack do Portainer), comparada em tempo constante, com bloqueio após tentativas falhas e registro em auditoria. Senha do Admin no código/repositório, gravada em banco ou log, comparação sem tempo constante ou sem bloqueio = alto.
- Senhas nunca versionadas: o repositório traz só `.env.example`, com marcadores.
- O front esconde botão por perfil, mas a regra vale no servidor (cruze os gates do Pinia/rotas Vue com os endpoints).

**Segredos e configuração (Setores C e G)**
- Connection string em `appsettings*.json`, no código Python ou em `docker-compose.yml` = crítico se for credencial real.
- Segredo em `Dockerfile` (`ENV`, `ARG`, `COPY .env`), em imagem ou em workflow do GitHub Actions fora de `secrets.*`.
- Defaults perigosos: `${VAR:-valor}` no compose com senha real ou previsível, sem validação de startup que recuse o default.
- Repositório privado e `.gitignore` do modelo presentes (`.env`, `*.pfx`, `*.key`, `secrets/`).

**Banco próprio (Setor C)**
- Backup: procure o script ou a rotina de backup do banco próprio, onde a cópia fica e o `docs/recuperacao-banco.md`. Sem backup, cópia só no mesmo servidor do banco ou restauração nunca testada = alto. Senha do banco dentro do script = alto.
- Usuário do app em produção como superusuário, ou o mesmo usuário rodando migration e servindo requisição = médio (alto se o servidor de banco é compartilhado com outros sistemas).
- Agente de IA ou conector MCP configurado para gravar no banco de produção sem autorização por operação (Setor H — SSH e produção pelo agente), ou credencial de produção escrita em instrução para agente = alto.
- Valor monetário ou quantidade decimal em `float`/`double`/`real` (entidade, DTO, coluna ou cálculo no Python) = alto: erra centavo em soma e comparação.
- Regra que só existe no código (obrigatório, único, faixa de valor) sem `NOT NULL`/`UNIQUE`/`CHECK`/chave estrangeira na migration = médio.
- CI sem `dotnet ef migrations has-pending-model-changes`, ou objeto criado à mão no banco sem migration = médio.

**Supabase (Setor C — só se o projeto usa)**
- Liste cada tabela dos schemas expostos pela API (`public` e os configurados) e confira nas migrations (`supabase/migrations/`) se há `enable row level security`. Tabela exposta sem RLS = crítico.
- Para cada tabela, explique em português quem pode ler, inserir, alterar e apagar (policies e `GRANT`s). Policy `using (true)` / `with check (true)` em tabela com dado de usuário = crítico; policy de leitura sem a de escrita correspondente = alto.
- View sem `security_invoker = true` sobre tabela com RLS, e função `security definer` sem checar `auth.uid()` ou sem `search_path` fixo = alto.
- Chave `service_role`/*secret*, senha do banco ou connection string no front, em `VITE_*`/`NEXT_PUBLIC_*`/`EXPO_PUBLIC_*`, no bundle ou no histórico do Git = crítico (a chave precisa ser trocada, não só removida).
- Bucket do Storage público com arquivo de usuário, ou sem policy = alto.
- Operação que grava em mais de uma tabela em chamadas separadas do cliente (sem RPC nem Edge Function) = alto quando envolve dinheiro, estoque ou saldo; médio nos demais.
- Tabela, policy ou função que existe no projeto de produção e não está em `supabase/migrations/` = médio. Um único projeto servindo desenvolvimento e produção = alto.
- MCP do Supabase com escrita no projeto de produção sem autorização por operação, ou agente de IA usando a `service_role` = alto.
- Sem backup além do que o plano oferece, ou restauração nunca testada = alto. Teto de gasto desligado em plano cobrado por uso = médio.

**Banco legado (Setores A, C e D)**
- Banco legado (`Repository/Legado/<Banco>/`): contexto EF que recusa `SaveChanges`, usuário só `SELECT` e teste que barra migration. Falta de qualquer trava = alto.
- Escrita direta no banco legado (SQL, EF ou SQLAlchemy) = crítico. Gravação em sistema externo só pela API oficial, só em `Infrastructure` (.NET).
- Repetição automática (retry/Polly) em chamada de **gravação** externa sem idempotência = alto (pode duplicar lançamento após timeout).
- SQL cru (`FromSqlRaw`, `ExecuteSqlRaw`, `text()` do SQLAlchemy) com concatenação = crítico; sem concatenação mas sem justificativa aprovada = baixo.

**Erros e logs (Setores A e D)**
- Erro HTTP sai como `ProblemDetails` / `application/problem+json` com `traceId` e **sem** stack trace, SQL ou caminho de arquivo em produção.
- Serilog e logs Python mascaram senha, token, segredo e CPF/CNPJ. Procure log de objetos inteiros de request/usuário.

**Front-end (Setor B)**
- `v-html` com conteúdo vindo da API ou do usuário sem sanitização (DOMPurify) = alto/crítico.
- Segredo em variável `VITE_*` (vai para o bundle público) = crítico.
- HTTP fora de `core/api/apiclient` (axios/fetch direto em componente) contorna interceptadores de autenticação e erro = médio.

**Docker e esteira (Setor G)**
- `Dockerfile` com usuário não-root e `HEALTHCHECK`; sem `latest` em imagem base (`FROM`) de produção sem digest/versão. As imagens do próprio app podem usar `latest` / `hml-latest` no compose: isso não é achado.
- Portas de banco e do serviço Python publicadas para fora da rede interna do compose = alto.
- Workflow do Actions com `pull_request_target` executando código do PR, ou segredos expostos em log = alto.

---

Ao final, consolide tudo no template do relatório (ver SKILL.md), do mais grave ao menos grave, e devolva a decisão ao usuário. Não corrija nada.
