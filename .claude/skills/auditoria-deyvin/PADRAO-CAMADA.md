# Camada do Padrão Pessoal — Portão 2

Esta camada adapta o método da Cloudflare (`SKILL.md` e arquivos de fase) ao **Portão 2 · Liberação para testes com usuários** da Planta do Padrão. Ela acrescenta regras e uma fase final; não remove nenhuma exigência de evidência do método original.

## 1. Quando usar

- **Portão 2:** antes de colocar um app em teste real com outras pessoas. Pedido típico: `/auditoria-deyvin` ou `/auditoria-deyvin portão 2`. Isso é **modo de auditoria completa** (full audit mode) — não pergunte de novo.
- **Revisão periódica** de apps em produção: mesmo fluxo, perfil `standard`.
- **Diff grande** já liberado antes: execução com escopo (`scoped run`) entre a última tag liberada e o `HEAD`.
- **Dúvida pontual** de segurança: modo orientação (guidance mode), sem arquivos.
- Não substitui o Portão 1 (`/auditoria-seguranca` + `/auditoria-performance`).

## 2. Valores padrão da configuração

| Item | Padrão Pessoal |
| :--- | :--- |
| Perfil | `standard`. Use `quick` para app pequeno (um serviço, poucas rotas) ou para reexecução após correções; `deep` só com pedido explícito. |
| Orçamento (`budget`) | Proponha um número de chamadas de agente **antes** do reconhecimento e espere o "ok" do usuário. Referência: `quick` 15–20, `standard` 30–50, `deep` 60+. Respeite o gate de orçamento do `SKILL.md`. |
| Diretório de saída | O padrão do método: `~/security-audit-skill/<repo>/run-<N>`, fora do repositório. **Nunca** use `docs/` do projeto como diretório de execução. |
| Idioma | Arquivos da execução (`findings.json`, `REPORT.md` etc.) seguem o método, em inglês. A Fase 7 entrega tudo em **pt-BR**. |
| Execuções anteriores | Sempre procure `run-*` anteriores do mesmo repositório e reaproveite, como manda o método. |

## 3. Execução de código do alvo (Windows)

As máquinas de desenvolvimento são Windows e **não têm o sandbox exigido** pelo método (sem rede externa, ambiente vazio, alvo somente leitura, escrita só em `scratch/`, limites de CPU/memória/tempo). Portanto:

- Não rode build, testes, `dotnet`, `npm`, `uv`, `docker` nem nenhum processo do alvo. Não tente improvisar um sandbox.
- Registre no `run-metadata.json` e no relatório: "execução somente leitura do código-fonte; sandbox indisponível".
- Consequência do método: um achado só vira `confirmed` com evidência de execução; sem sandbox, os achados com trilha completa no código ficam como `needs_validation` com o bloqueio `sandbox_indisponivel` e um plano de validação local. **Isso não diminui a gravidade para o portão**: a Fase 7 calcula a *gravidade estimada pela trilha de código* (seção 6).
- Se o usuário disser que há um sandbox válido (ex.: container Docker com `--network none`, alvo montado somente leitura e limites de recurso), confirme cada controle antes de usar.

## 4. Unidades obrigatórias no ledger (5 falhas do ManoDeyvin)

Além das unidades que o reconhecimento derivar, a cobertura **precisa** ter pelo menos uma unidade para cada item abaixo, por subsistema (API .NET, serviço Python, front Vue). Se não se aplicar (ex.: projeto sem front), registre `not_applicable` com o motivo — nunca omita.

| # | Falha (ManoDeyvin) | Bloco de classe de ataque |
| :--- | :--- | :--- |
| D1 | Banco sem tranca — isolamento por dono/tenant | `PADRAO-STACK.md#D1 Isolamento por dono` + `DATA-ISOLATION-AND-LIFECYCLE.md#Missing tenant or owner enforcement` |
| D2 | Permissão definida só no navegador | `PADRAO-STACK.md#D2 Permissão só no navegador` + `ATTACK-CLASSES.md#Access control` |
| D3 | IDOR — objeto por ID sem checar posse | `PADRAO-STACK.md#D3 IDOR` + `ATTACK-CLASSES.md#Access control` |
| D4 | Chaves expostas (hardcode, defaults, histórico, bundle) | `PADRAO-STACK.md#D4 Segredos expostos` + `ATTACK-CLASSES.md#Cryptography and secrets` |
| D5 | Entrada sem tratamento (XSS) | `PADRAO-STACK.md#D5 XSS` + `CLIENT-SIDE.md#DOM-based XSS` + `ATTACK-CLASSES.md#Injection` (e-mail e templates no servidor) |

Regras do ManoDeyvin que valem para essas unidades:

- Percorra **todos** os handlers de rota do backend, não amostras (D2, D3).
- Cruze cada gate de perfil do front (rotas Vue, Pinia, `v-if` por perfil) com o endpoint correspondente (D2).
- Verifique o histórico git e o bundle do front por segredos (D4). Leitura do histórico (`git log -p`, `git log -S`) é inspeção de fonte, não execução do alvo.
- Registre também o que está **correto**, com evidência (vira "Pontos fortes" na Fase 7).

## 5. Companion obrigatória

Selecione sempre [PADRAO-STACK.md](PADRAO-STACK.md) — stack do padrão e seção 13 da checklist — para toda unidade de API, serviço Python, front, Docker e esteira. Ela segue o formato das companions do método (`Core discipline`, classes, `Universal moves`, `Validation rules`).

**Conformidade não é vulnerabilidade.** O método proíbe apresentar desvio de checklist como vulnerabilidade (anti-padrão 1). Por isso:

- Violação da seção 13 **com** fronteira de confiança e resultado concretos → candidato normal, segue as Fases 2–5.
- Violação da seção 13 **sem** fronteira demonstrada (ex.: falta `HEALTHCHECK`, `ProblemDetails` sem `traceId`) → anote no campo `hardening` do hunter, com arquivo:linha. A Fase 7 lista essas notas na seção "Conformidade com o Padrão", com a gravidade que a seção 13 manda.

## 6. Fase 7 — Portão 2

Depois que a Fase 6 terminar (ou a execução for marcada `incomplete`), siga [PORTAO-2-RELATORIO.md](PORTAO-2-RELATORIO.md). Ela:

1. traduz e consolida os registros finais em pt-BR;
2. calcula a **gravidade para o portão**: a gravidade do registro `confirmed`, ou a *gravidade estimada pela trilha de código* para `needs_validation` cujo único bloqueio é a falta de sandbox;
3. aplica a decisão do Portão 2 (crítica/alta bloqueia);
4. gera o PDF e as issues do GitHub em `docs/security-audit/` do projeto — **única** escrita permitida dentro do repositório alvo, e só nessa fase.

`findings.json` continua obedecendo ao schema e aos validadores: a gravidade estimada vive só nos arquivos da Fase 7, nunca em `findings.json`.

## 7. Regras que não mudam

- Só lê. Não corrige código, não abre PR, não cria issue no GitHub (entrega o texto das issues).
- Não acessa ambiente publicado, banco real nem Portainer.
- Não instala dependências globais. A geração do PDF da Fase 7 usa ambiente isolado.
- Achado aceito sem correção vai para "Desvios do padrão" no `README.md` do projeto (o quê, por quê, até quando) — decisão do dono do projeto, não da skill.
