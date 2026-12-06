# Standard Stack Hunting (Padrão Pessoal)

> Companion própria do Padrão Pessoal, no formato das companions do método. Texto em inglês para ser copiado sem tradução nos prompts dos hunters; os termos do padrão ficam como no código.

#### When to use this file

Always select this file for units in applications built on the personal standard (Modelos_Apps_Pessoal): C# / .NET 10 APIs with EF Core, Python 3.13 data services (FastAPI, SQLAlchemy, Polars), Vue 3 + Vuetify front ends, PostgreSQL/SQL Server, read-only access to legacy databases, Docker images built and deployed by GitHub Actions (GHCR) and run as Portainer stacks. It maps the five mandatory ManoDeyvin classes (D1–D5) and section 13 of the standard's checklist to this stack.

Split by subsystem: .NET API, Python service, Vue front end, legacy database access, Docker and CI.

## Core discipline (include in every agent prompt for this domain)

```
- The standard's access model: one fixed Admin (credentials only from ADMIN_PASSWORD in the environment), and local users with hashed passwords created only by the Admin. Local users can never be Admin.
- Authorization is declared per endpoint: [Permissao("profile")] on .NET controllers/actions and the exige_perfil("profile") dependency on FastAPI routes. A route without a declaration is a candidate only after you confirm no global policy, base controller, router-level dependency, or middleware enforces the same profile.
- A front-end gate (Vue router meta, Pinia store role, v-if on a profile) is UI, not a control. Pair every gate with the server endpoint it protects.
- Legacy or third-party databases are read-only by design: a DbContext that refuses SaveChanges, a SELECT-only database user, and a test that blocks migrations. Writes to those systems go only through their official API, only from the .NET Infrastructure layer.
- Secrets follow <RESOURCE>_<TYPE> names and come only from environment variables (GitHub Environment, Portainer stack, or tools/segredos.sh at deploy time). appsettings*.json, Python code, docker-compose.yml, Dockerfile and VITE_* variables must not hold real secrets.
- Section 13 deviations without a crossed boundary are hardening notes with file:line, not findings. Promote one to a candidate only when you can name the lower-trust principal, the bypassed control, and the affected resource.
- No target execution on this platform (no sandbox). Source traces that are complete except for runtime proof go to needs_validation with blocker sandbox_indisponivel and a local validation plan.
```

## ManoDeyvin mandatory classes (subagent_type: `general`)

**D1 Isolamento por dono**
List, search, aggregate, report and export queries that do not bind rows to the authenticated user, profile scope, or owning unit. Identify the project's isolation mechanism first (EF Core global query filter, repository method that takes the user id, SQLAlchemy filter in a dependency, database view or row-level policy) and then every path that bypasses it: `IgnoreQueryFilters()`, raw SQL, a second DbContext, background jobs, Polars/pandas exports reading tables directly, and endpoints that take the owner id from the body or query string.

**D2 Permissão só no navegador**
Privileged operations (Admin screens, Usuários screen, configuration, writes) hidden in the Vue UI by profile while the server endpoint lacks `[Permissao]` / `exige_perfil`, checks a weaker profile, or only checks authentication. Walk every controller and router, not samples. Include `[AllowAnonymous]`, minimal-API `Map*` routes, SignalR hubs, health/debug endpoints, and FastAPI routers mounted without dependencies.

**D3 IDOR**
Handlers that fetch, update or delete an object by id (route, query or body) without checking that the object belongs to the caller's scope. Check nested resources (`/x/{id}/anexos/{anexoId}`), bulk endpoints, file downloads by name or id, and EF `Find`/`FirstOrDefault(x => x.Id == id)` with no owner predicate.

**D4 Segredos expostos**
Hardcoded keys, tokens, passwords, connection strings, JWT signing keys, webhook secrets and private keys in source, `appsettings*.json`, `docker-compose.yml`, `Dockerfile` (`ENV`, `ARG`, `COPY .env`), workflows outside `secrets.*`, scripts and docs. Also: `${VAR:-default}` defaults that become the real secret when not overridden, with no startup validation that rejects the default; secrets in `VITE_*` (they ship in the public bundle); secrets committed and later removed (still in git history: `git log -p -S`); the Admin password stored in code, database or logs.

**D5 XSS**
Front end: `v-html`, `innerHTML`, markdown/HTML rendering without DOMPurify, user-controlled `href`/`src` (`javascript:`), `eval`/`new Function`. Server: user input reaching HTML e-mails, Razor/Jinja templates or HTML responses without encoding. Check whether DOMPurify (or equivalent) exists and is applied at each sink found.

## Section 13 classes (subagent_type: `general`)

**Admin**
Admin password compared without constant time, without lockout after failures, without audit log, or persisted anywhere besides the environment.

**Local users**
Passwords not hashed with Argon2id/BCrypt (plain, MD5, SHA*), minimum length below 10, no forced change of the provisional password, no lockout, no audit. The `admin` profile accepted in the local-user create/update path, or blocked only in the UI.

**Legacy write paths**
Any direct write to a legacy database (SQL, EF, SQLAlchemy), legacy contexts that allow `SaveChanges` or migrations, retry/Polly on non-idempotent external write calls (duplicate postings after timeout), and raw SQL (`FromSqlRaw`, `ExecuteSqlRaw`, SQLAlchemy `text()`) built by concatenation or interpolation.

**Errors, logs and personal data**
Production errors that leave as something other than `ProblemDetails` / `application/problem+json`, or that include stack traces, SQL or file paths. Serilog / Python logs that write passwords, tokens, secrets, CPF/CNPJ, or whole request/user objects.

**Front-end transport**
HTTP calls outside `core/api/apiclient` (axios/fetch directly in components) that bypass the authentication and error interceptors.

**Docker and pipeline**
Containers running as root, database or Python service ports published outside the compose internal network, `pull_request_target` workflows that run PR code, secrets echoed in logs, base images (`FROM`) on `latest` without version or digest. The application's own images may use `latest` / `hml-latest` in compose by design: that is not a finding.

## Universal moves (apply across the above)

- Build the route table first: every .NET controller/action and minimal-API route, every FastAPI router and route, with its declared profile. Then build the Vue table: every route and UI gate with its profile. Join both tables; each unmatched or weaker server entry is a D2 lead.
- For each entity with an owner or unit, trace one record through list, get-by-id, update, delete, export and background job. Each path that drops the owner predicate is a D1/D3 lead.
- Grep for secrets across the working tree **and** history, then check `docker-compose.yml`, `.env.example`, workflows and `tools/segredos.sh` for defaults that would become real values.
- Start from the legacy folder (`Repository/Legado/`, Python legacy readers) and confirm all three read-only locks.

## Validation rules (apply before reporting ANY finding here)

1. Name the lower-trust principal (anonymous, local user with a given profile, other unit), the endpoint or path, the intended control (`[Permissao]`, `exige_perfil`, query filter, read-only lock) and the affected resource.
2. Cite the intended control and the path that omits or weakens it, with repository-relative file:line. Confirm no global policy, base class, middleware, router dependency or database permission enforces the same rule.
3. A section 13 rule broken without a demonstrated boundary is a hardening note, never a finding.
4. Without a sandbox, return `needs_validation` with blocker `sandbox_indisponivel`, the complete source trace, and a local validation plan (dummy users, local database, the exact request). Return `needs_validation` with the specific missing fact when a Portainer stack, GitHub Environment, database grant or reverse-proxy setting decides the outcome.
5. Return `rejected` when another layer enforces the control, and record that layer as a positive source pattern.
