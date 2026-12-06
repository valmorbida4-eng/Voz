# Fase 7 — Relatório do Portão 2 (pt-BR)

Roda depois da Fase 6, ou depois de a execução ser marcada `incomplete`. Lê só os arquivos finais da execução (`findings.json`, `coverage-ledger.json`, `REPORT.md`, `FINDINGS-DETAIL.md`, `NEEDS-VALIDATION.md` e as notas `hardening` do ledger). **Não muda veredito, trilha nem gravidade de `findings.json`.**

## 1. Gravidade para o portão

Para cada registro, defina a coluna **Gravidade (Portão 2)**:

| Registro | Gravidade (Portão 2) | Rótulo no relatório |
| :--- | :--- | :--- |
| `confirmed` | a `overall_severity` do registro | "confirmada" |
| `needs_validation` cujo **único** bloqueio é `sandbox_indisponivel` e cuja trilha vai de `entrypoint` a `sink` sem lacuna | estime com as âncoras de gravidade do `SKILL.md` (critical/high/medium/low/informational), supondo que a execução local confirmaria a trilha | "estimada pelo código" |
| `needs_validation` que depende de fato de implantação (Portainer, Environment do GitHub, permissão no banco, proxy) | sem gravidade; informe a gravidade que **teria** se o fato for confirmado | "a validar com o dono" |
| `rejected` | — | não entra como achado; vira ponto forte quando mostra um controle que funciona |
| Nota de conformidade (seção 13, sem fronteira demonstrada) | a gravidade que a seção 13 manda (regra 🔴 PROIBIDO = no mínimo alta) | "conformidade" |

A estimativa é do parent, registrada com a justificativa em uma linha. Na dúvida entre duas gravidades, use a menor e diga por quê.

Escala em pt-BR: crítica · alta · média · baixa · informativa.

## 2. Decisão do Portão 2

- **BLOQUEADO** — existe crítica ou alta "confirmada" ou "estimada pelo código". Também bloqueia: nota de conformidade alta/crítica nas regras de acesso (Setor F), segredos ou banco legado somente leitura.
- **CONDICIONADO** — nenhum bloqueio, mas há item "a validar com o dono" que seria crítico/alto; a liberação depende do dono confirmar cada fato e registrar a resposta.
- **LIBERADO** — nenhum dos casos acima. Médias e baixas viram issues com prazo.
- Execução `incomplete`, `quick` ou com escopo: a decisão vale só para o que foi coberto; diga isso no topo do relatório.
- Achado aceito sem correção só deixa de bloquear quando estiver em "Desvios do padrão" no `README.md` do projeto, com o quê, por quê, quem aprovou e até quando.

## 3. Onde gravar

Única escrita dentro do repositório alvo, sempre em `docs/security-audit/AAAA-MM-DD/`:

| Arquivo | Conteúdo |
| :--- | :--- |
| `relatorio.md` | relatório completo em pt-BR (seção 4) |
| `relatorio-auditoria-seguranca.pdf` | o mesmo conteúdo, visual (seção 5) |
| `issues.md` | texto das issues do GitHub (seção 6) |
| `gerar_relatorio.py` (ou equivalente) | script que regera o PDF a partir de `dados.json` |
| `dados.json` | dados usados no PDF: achados traduzidos, gravidade para o portão, decisão, contagens |

Não copie para o repositório o diretório da execução, os `scratch/` dos agentes nem qualquer valor de segredo encontrado: cite arquivo:linha e mascare o valor (`abc…xyz`).

## 4. Conteúdo do relatório (`relatorio.md` e PDF)

1. **Capa:** "Relatório de Auditoria de Segurança — <nome do projeto>", data, versão (`VERSION`) e commit auditados, perfil, orçamento usado × planejado, e a **decisão do Portão 2** em destaque.
2. **Nota de método:** método Cloudflare + camada do padrão; execução somente leitura (sem sandbox); como cada falha D1–D5 foi mapeada para a stack detectada; o que ficou fora de escopo (ambiente publicado).
3. **Resumo executivo:** total por gravidade para o portão, gráfico de rosca por gravidade e gráfico de barras por categoria (D1–D5, seção 13, outras). Paleta: crítica `#B91C1C`, alta `#EA580C`, média `#D97706`, baixa `#2563EB`, ponto forte `#059669`.
4. **Pontos fortes:** o que foi verificado e está correto, com evidência arquivo:linha (inclui controles que levaram a `rejected`).
5. **Pontos fracos:** os riscos centrais, em poucas linhas.
6. **Achados detalhados**, por categoria: Gravidade (com rótulo) | Arquivo:linha | Descrição | Por que é explorável | Correção recomendada. Liste arquivo por arquivo, linha por linha.
7. **A validar com o dono:** fato que falta, verificação segura sugerida, gravidade se confirmado.
8. **Conformidade com o Padrão (seção 13):** notas de conformidade com arquivo:linha e gravidade.
9. **Recomendações priorizadas:** P1, P2, P3…
10. **Cobertura:** unidades cobertas, candidatas, bloqueadas, adiadas e fora de escopo; resultado do crítico final; execuções anteriores usadas. Nunca diga que a auditoria esgotou o alvo.
11. **Issues para o GitHub** (seção 6).

## 5. Geração do PDF

- A4, margens ~2 cm, cabeçalho e rodapé com o nome do relatório e o número da página; chips de gravidade coloridos na tabela de achados.
- Logo do projeto na capa se ele tiver `logo.png`.
- Nada instalado globalmente: crie o ambiente isolado **fora** do repositório (ex.: venv Python com `reportlab` + `matplotlib` no diretório da execução) ou use HTML → PDF com um navegador headless já instalado (Edge: `msedge --headless --print-to-pdf`).
- Confira o PDF gerado: número de páginas, gráficos renderizados, tabelas legíveis. Corrija defeitos antes de entregar.

## 6. Issues para o GitHub

Em `issues.md` e no fim do PDF, uma issue por achado acionável, entre `--- ISSUE n ---` e `--- FIM ISSUE n ---`:

- Título: `[Segurança] <descrição curta>`
- Labels: `security` + a gravidade (`critica`, `alta`, `media`, `baixa`)
- Problema e por que é explorável; rótulo da gravidade (confirmada / estimada pelo código / a validar)
- Evidência: arquivo:linha com o trecho de código (segredos mascarados)
- Impacto
- Correção sugerida (a menor correção eficaz, do registro)
- Critérios de aceite em checklist verificável, incluindo o teste de regressão

Agrupe achados triviais do mesmo tema numa issue só. **Não crie as issues no GitHub**: entregue o texto; quem abre é a equipe.

## 7. Entrega no chat

Ao final, mostre: a decisão do Portão 2, a lista de achados (arquivo por arquivo, linha por linha) com a gravidade para o portão, o caminho do diretório da execução e de todos os arquivos gerados em `docs/security-audit/AAAA-MM-DD/`. Pare e pergunte o que a equipe quer atacar primeiro.
