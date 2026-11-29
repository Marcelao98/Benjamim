# Benjamim — Especificação completa do projeto

> Documento para o Claude Code local. Leia inteiro antes de escrever qualquer código.
> Idioma da conversa comigo: português. Código, nomes de arquivos, comentários e commits: inglês.

---

## 0. Como trabalhar (regras para você, Claude Code)

1. **Não assuma, verifique.** Nomes de pacotes, flags de CLI e tipos do SDK mudam. Confirme no `npm view`, no `--help` do CLI e nos tipos do SDK instalado antes de usar.
2. **Trabalhe em fases** (seção 13). Cada fase tem critérios de aceite. Ao terminar uma fase: rode os testes, faça commit, **pare e me mostre o resultado** (saída dos comandos, não só "funcionou"). Só avance quando eu disser.
3. **Commits pequenos**, no formato Conventional Commits (`feat(core): ...`, `fix(server): ...`).
4. **Se algo contradisser este documento**, pare e me pergunte em vez de decidir sozinho. Decisões de arquitetura que mudem o contrato público (seção 5) exigem minha aprovação.
5. **Nada de código morto, features extras ou abstrações "para o futuro"** além do que está aqui. Roadmap (seção 15) é só roadmap.
6. Mantenha um arquivo `docs/DECISIONS.md` (ADR curto) registrando cada decisão não óbvia que você tomar.
7. Segredos nunca entram no repositório. `.env` no `.gitignore`.

---

## 1. Visão

**Benjamim** (como o adaptador de tomada "T"): uma base reutilizável que liga **uma interface de chat** a **qualquer agente de código** instalado na minha máquina, por uma entrada única.

Problema que resolve: hoje cada agente (OpenCode, Codex, Claude Code…) tem sua própria interface. Quero construir projetos futuros (painéis, ferramentas internas, dashboards) que tenham um chat com agentes **sem reescrever a integração toda vez**.

Agentes alvo da v1: **OpenCode**, **Codex CLI**, **Claude Code**.

### O que o Benjamim É
- Uma **biblioteca em camadas** (core, adapters, server, UI) que posso importar em outros projetos.
- Um **gateway local** que sobe os agentes como processos e fala com eles por um protocolo padrão.
- Uma **UI de chat embutível** com seletor de agente, streaming, tool calls e aprovação de permissões.

### O que o Benjamim NÃO é
- Não é um app de acesso remoto/mobile (isso o Happier já faz).
- Não é um novo agente. Ele só conecta e roteia.
- Não é multiusuário nem SaaS na v1. É local, para uma pessoa.

---

## 2. Princípios de design

1. **O chat não sabe qual agente está do outro lado.** Toda a UI conversa com eventos normalizados.
2. **Protocolo padrão primeiro.** Usar o **ACP (Agent Client Protocol)** como idioma comum. Agentes fora do ACP entram por adapters pequenos.
3. **Adicionar agente = editar configuração**, não código (quando o agente fala ACP).
4. **Camadas com dependência em uma só direção**: `core` ← `adapters` ← `server` ← `ui`/apps. O `core` não importa nada do resto.
5. **Headless primeiro, visual depois.** A lógica da UI (hooks/estado) é separada dos componentes visuais.
6. **Seguro por padrão.** Gateway só em loopback, com token, e só executa o que está na config.
7. **Observável.** Todo evento relevante gera log estruturado; dá para depurar um agente sem adivinhar.

---

## 3. Stack

| Item | Escolha | Motivo |
|---|---|---|
| Linguagem | TypeScript (strict) | Contratos tipados entre camadas |
| Runtime | Node >= 22 | Já presente; WebSocket e fetch nativos |
| Gerenciador | pnpm workspaces | Monorepo simples |
| Build libs | tsup (ESM + d.ts) | Pacotes publicáveis |
| Server | Fastify + `@fastify/websocket` (ou `ws` puro se mais simples) | Leve, tipado |
| Validação | zod | Schemas de config e de mensagens WS |
| ACP | `@agentclientprotocol/sdk` | SDK oficial TypeScript |
| UI | React 19 + Vite | Componente embutível |
| Estado UI | Zustand ou `useReducer` | Mínimo |
| Estilo UI | CSS variables + CSS modules (sem framework de UI pesado) | Fácil de tematizar ao embutir |
| Testes | Vitest | Unit + integração |
| Lint/format | Biome (ou ESLint+Prettier) | Rápido |
| Logs | pino | JSON estruturado |
| Persistência v1 | JSONL em disco (`~/.benjamim/sessions/`) | Zero dependência; trocar por SQLite no roadmap |

Adapters ACP a verificar no npm (versões já vistas, **reconfirme**):
- OpenCode: nativo, comando `opencode acp` (precisa de `opencode auth login` feito antes).
- Codex: `@zed-industries/codex-acp`.
- Claude Code: `@zed-industries/claude-agent-acp` (o `@zed-industries/claude-code-acp` é o antigo; prefira o novo, mas confirme).

---

## 4. Arquitetura

```
┌──────────────────────────────────────────────────────────────┐
│  Apps (playground, projetos futuros)                         │
│   └─ <ChatPanel /> de @benjamim/ui   ou   cliente WS próprio │
└───────────────▲──────────────────────────────────────────────┘
                │ WebSocket (protocolo Benjamim, seção 6)
┌───────────────┴──────────────────────────────────────────────┐
│  @benjamim/server  (gateway local, 127.0.0.1)                │
│   ├─ AgentRegistry      (lê agents.json, valida)             │
│   ├─ ProcessSupervisor  (spawn/restart/kill dos agentes)     │
│   ├─ SessionManager     (sessões, fila de prompts, switch)   │
│   ├─ HistoryStore       (transcript próprio, JSONL)          │
│   ├─ PermissionBroker   (encaminha pedidos para a UI)        │
│   └─ Transport WS + Auth (token, Origin check)               │
└───────────────▲──────────────────────────────────────────────┘
                │ interface AgentAdapter (seção 5)
┌───────────────┴──────────────────────────────────────────────┐
│  @benjamim/adapter-acp   (+ futuros: openai-compat, command) │
│   └─ fala ACP/JSON-RPC por stdio com o processo do agente    │
└───────────────▲──────────────────────────────────────────────┘
                │ stdio (newline-delimited JSON-RPC)
        ┌───────┴───────┬───────────────┬─────────────────┐
     opencode acp    codex-acp    claude-agent-acp     (outros)
```

### Divisão do monorepo

```
benjamim/
├─ packages/
│  ├─ core/            @benjamim/core
│  ├─ adapter-acp/     @benjamim/adapter-acp
│  ├─ server/          @benjamim/server
│  └─ ui/              @benjamim/ui
├─ apps/
│  └─ playground/      app Vite para testar tudo
├─ scripts/
│  └─ spike.ts         teste de ponta a ponta via CLI (Fase 1)
├─ docs/
│  ├─ DECISIONS.md
│  ├─ ARCHITECTURE.md
│  └─ ADDING_AN_AGENT.md
├─ agents.example.json
├─ pnpm-workspace.yaml
├─ tsconfig.base.json
└─ README.md
```

Regras de dependência (imponha com lint/`dependency-cruiser` ou checagem simples no CI):
- `core`: zero dependências de runtime além de `zod`.
- `adapter-acp`: depende de `core` e `@agentclientprotocol/sdk`.
- `server`: depende de `core`, `adapter-acp`, `fastify`, `pino`.
- `ui`: depende **só** de `core` (tipos/protocolo) e `react`. Nunca importa `server` nem `adapter-acp`.

---

## 5. Contratos públicos (`@benjamim/core`)

Estes tipos são a espinha do projeto. Implemente, valide com zod onde cruzar fronteira, e **não mude sem me avisar**.

```ts
// ---- Config ----
export interface AgentConfig {
  id: string;                    // "opencode"
  label: string;                 // "OpenCode"
  kind: 'acp';                   // v1 só 'acp'; roadmap: 'openai-compat' | 'command'
  command: string;               // "opencode"
  args?: string[];               // ["acp"]
  env?: Record<string, string>;
  cwd?: string;                  // default: cwd da sessão
  enabled?: boolean;
}

// ---- Capacidades descobertas na conexão ----
export interface AgentCapabilities {
  loadSession: boolean;
  images: boolean;
  modes?: { id: string; label: string }[];
  models?: { id: string; label: string }[];
  authMethods?: { id: string; label: string }[];
}

// ---- Eventos normalizados (agente -> UI) ----
export type AgentEvent =
  | { type: 'message_delta'; sessionId: string; messageId: string; text: string }
  | { type: 'thought_delta'; sessionId: string; messageId: string; text: string }
  | { type: 'tool_call'; sessionId: string; toolCallId: string; title: string;
      kind?: ToolKind; status: ToolStatus; rawInput?: unknown; locations?: string[] }
  | { type: 'tool_update'; sessionId: string; toolCallId: string;
      status?: ToolStatus; content?: ToolContent[] }
  | { type: 'plan'; sessionId: string; entries: { text: string; status: string }[] }
  | { type: 'permission_request'; sessionId: string; requestId: string;
      toolCallId?: string; title: string; options: PermissionOption[] }
  | { type: 'turn_end'; sessionId: string; stopReason: StopReason }
  | { type: 'status'; agentId: string; state: 'starting'|'ready'|'busy'|'crashed'|'stopped' }
  | { type: 'error'; sessionId?: string; agentId?: string; code: string; message: string };

export type ToolKind = 'read'|'edit'|'delete'|'move'|'search'|'execute'|'think'|'fetch'|'other';
export type ToolStatus = 'pending'|'in_progress'|'completed'|'failed';
export type StopReason = 'end_turn'|'max_tokens'|'max_turn_requests'|'refusal'|'cancelled';
export interface PermissionOption { optionId: string; name: string; kind: 'allow_once'|'allow_always'|'reject_once'|'reject_always' }
export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'diff'; path: string; oldText?: string; newText: string }
  | { type: 'terminal'; terminalId: string };

// ---- Contrato do adapter ----
export interface AgentAdapter {
  readonly id: string;
  start(): Promise<AgentCapabilities>;               // spawn + initialize (+ authenticate se preciso)
  newSession(opts: { cwd: string; mode?: string; model?: string }): Promise<{ sessionId: string }>;
  loadSession?(opts: { sessionId: string; cwd: string }): Promise<void>;
  prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent>; // termina em turn_end
  cancel(sessionId: string): Promise<void>;
  respondPermission(requestId: string, optionId: string | 'cancelled'): void;
  setMode?(sessionId: string, modeId: string): Promise<void>;
  setModel?(sessionId: string, modelId: string): Promise<void>;
  stop(): Promise<void>;                              // encerra o processo com segurança
}
export interface PromptInput { text: string; attachments?: { name: string; mime: string; dataBase64: string }[] }
```

> Os nomes acima são o **contrato do Benjamim**. O `adapter-acp` traduz dos tipos do SDK ACP para estes. Se o SDK tiver nomes diferentes, a tradução fica dentro do adapter; o `core` não vaza tipos do SDK.

### Mapeamento ACP → AgentEvent (verifique contra os tipos reais do SDK)
- `session/update` com `agent_message_chunk` → `message_delta`
- `agent_thought_chunk` → `thought_delta`
- `tool_call` / `tool_call_update` → `tool_call` / `tool_update`
- `plan` → `plan`
- `session/request_permission` (requisição do agente) → `permission_request`; a resposta volta via `respondPermission`
- resposta do `session/prompt` com `stopReason` → `turn_end`
- Capacidades do cliente na v1: declarar o **mínimo** (sem `fs` e sem `terminal` delegados); o agente usa as ferramentas próprias. Documente isso no DECISIONS.md.

---

## 6. Protocolo WebSocket (cliente ↔ server)

Todas as mensagens são JSON validadas por zod, definidas em `@benjamim/core/protocol`.

**Cliente → Server**
- `hello { token, clientVersion }`
- `agents.list`
- `session.create { agentId, cwd, mode?, model? }`
- `session.list` / `session.open { sessionId }` / `session.close { sessionId }`
- `prompt.send { sessionId, text, attachments? }`
- `prompt.cancel { sessionId }`
- `permission.respond { requestId, optionId | 'cancelled' }`
- `session.switchAgent { sessionId, toAgentId, strategy: 'replay'|'summary'|'fresh' }`

**Server → Cliente**
- `hello.ok { serverVersion }` / `hello.denied`
- `agents { agents: [{id,label,status,capabilities}] }`
- `session.created { sessionId, agentId }`
- `session.history { sessionId, items }` (ao abrir)
- `event { event: AgentEvent }` (stream)
- `error { code, message }`

Regras: versionar o protocolo (`protocolVersion`), rejeitar mensagem desconhecida com erro claro, e permitir **reconexão do cliente** retomando o stream da sessão a partir do histórico.

---

## 7. Server — módulos

| Módulo | Responsabilidade |
|---|---|
| `config` | Carrega e valida `agents.json` (zod). Caminho: `--config`, senão `./agents.json`, senão `~/.benjamim/agents.json`. |
| `registry` | Lista agentes, estado, capacidades. Instancia adapters sob demanda (lazy start). |
| `supervisor` | Spawn com `child_process`, captura stderr para log, detecta crash, restart com backoff (máx 3), encerra no SIGINT/SIGTERM sem deixar órfãos. |
| `sessions` | Cria/abre/fecha sessões, uma **fila de prompts por sessão** (um turno por vez), cancelamento, timeout opcional. |
| `history` | Grava cada evento relevante em `~/.benjamim/sessions/<id>.jsonl`. Reidrata a UI ao reabrir. Fonte da verdade do transcript. |
| `permissions` | Mantém pedidos pendentes (`requestId` → resolver), expira com timeout, resolve como `cancelled` se a UI cair. |
| `switch` | Troca de agente numa sessão (seção 8). |
| `transport` | HTTP + WS, auth por token, checagem de `Origin`, rate limit básico. |
| `observability` | pino com `agentId`, `sessionId`, `requestId` em todo log; endpoint `GET /healthz`. |

CLI do server: `benjamim dev` (sobe gateway + serve a UI do playground), `benjamim doctor` (checa Node, CLIs instalados, versões, login do OpenCode, e roda um `initialize` rápido em cada agente habilitado).

---

## 8. Troca de agente no meio da conversa

O Benjamim guarda o **próprio transcript** (history). Ao trocar de agente (`session.switchAgent`):

- `fresh`: nova sessão no agente destino, sem contexto.
- `replay`: nova sessão; envia como primeiro prompt um bloco de contexto com os últimos N turnos (texto + resumo de tool calls, sem outputs enormes), marcado claramente como "contexto de conversa anterior".
- `summary`: pede ao agente **de origem** um resumo curto e envia o resumo ao destino.

Registrar no transcript um marcador `agent_switched { from, to, strategy }`. Deixar explícito na UI que o agente novo **não** tem o estado interno do anterior (arquivos já lidos, etc.), só o texto passado.

---

## 9. UI (`@benjamim/ui`)

Camadas internas:
1. **`client`**: wrapper do WebSocket (reconexão, hello, parse zod). Sem React.
2. **`store`/hooks**: `useBenjamim()`, `useSession(id)`, `useAgents()`, `usePermissions()`. Estado derivado dos eventos (reducer puro, testável).
3. **Componentes visuais**: `ChatPanel` (completo), e peças soltas: `MessageList`, `Message`, `ToolCallCard`, `DiffView`, `PlanView`, `PermissionPrompt`, `Composer`, `AgentSwitcher`, `StatusBadge`.

Requisitos:
- Streaming token a token sem re-render do histórico inteiro.
- Markdown nas mensagens (sanitizado; sem HTML cru).
- `ToolCallCard` com título, kind, status e conteúdo expansível; diffs com visualização lado a lado simples.
- `PermissionPrompt` bloqueante visível, com as opções vindas do agente (allow once/always, reject).
- Botão de cancelar o turno; estado "busy" claro.
- **Tematizável por CSS variables** (`--bj-bg`, `--bj-fg`, `--bj-accent`, …) para encaixar em outros projetos.
- Props principais do `ChatPanel`: `serverUrl`, `token`, `defaultAgentId?`, `cwd?`, `onEvent?`, `className?`.
- Acessibilidade básica: foco no composer, `aria-live` no stream, navegação por teclado nos prompts de permissão.

---

## 10. Segurança (obrigatório)

- Server escuta **apenas** em `127.0.0.1` (nunca `0.0.0.0`).
- **Token** aleatório gerado no start (impresso no terminal, ou lido de `BENJAMIM_TOKEN`). Exigido no `hello`.
- Validar `Origin` do WebSocket contra uma allowlist (default: `http://localhost:*`, `http://127.0.0.1:*`).
- Só executa comandos que estão no `agents.json`. **Nunca** executar comando vindo do cliente.
- `cwd` de sessão: validar que é caminho absoluto existente; opção `allowedRoots` na config para restringir.
- Env dos agentes: herdar só uma allowlist de variáveis + as declaradas em `env`. Não vazar o ambiente inteiro nos logs.
- Logs nunca imprimem token nem chaves de API.
- Pedidos de permissão do agente **sempre** passam pela UI; não existe "auto-aprovar tudo" na v1 (apenas `allow_always` escolhido explicitamente pelo usuário, escopo da sessão).
- Documentar o modelo de ameaça em `docs/ARCHITECTURE.md` (quem pode falar com o gateway e o que ele pode fazer).

---

## 11. Configuração (`agents.json`)

```json
{
  "server": { "host": "127.0.0.1", "port": 7777, "allowedRoots": ["/home/me/projects"] },
  "agents": [
    { "id": "opencode", "label": "OpenCode", "kind": "acp", "command": "opencode", "args": ["acp"] },
    { "id": "codex",    "label": "Codex",    "kind": "acp", "command": "npx", "args": ["-y", "@zed-industries/codex-acp"] },
    { "id": "claude",   "label": "Claude Code", "kind": "acp", "command": "npx", "args": ["-y", "@zed-industries/claude-agent-acp"] }
  ]
}
```

Adicionar um agente novo que fale ACP = acrescentar um objeto. `docs/ADDING_AN_AGENT.md` explica isso e como escrever um adapter novo quando não falar ACP.

---

## 12. Testes e qualidade

- **core**: unit tests dos schemas zod e do reducer de eventos.
- **adapter-acp**: teste com um **agente ACP fake** (script Node que fala JSON-RPC) cobrindo: initialize, newSession, prompt com streaming, tool call, permission request, cancel, crash do processo.
- **server**: integração com adapter fake: fila de prompts, reconexão do cliente, expiração de permissão, auth/Origin rejeitando indevidos.
- **ui**: testes do reducer/hooks e de `PermissionPrompt` (Testing Library).
- **Integração real (opcional)**: roda só se o CLI existir (`describe.skipIf`). Prompt trivial ("responda apenas OK") para cada agente.
- CI local: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`.
- Cobertura mínima desejada no `core` e `adapter-acp`: 80%.

---

## 13. Fases (pare ao fim de cada uma)

### Fase 0 — Reconhecimento e fundação
- Verificar Node, pnpm, e se `opencode`, `codex`, `claude` existem (`--version`). Listar o que falta.
- Confirmar no `npm view` os pacotes da seção 3; ler `--help`/docs do `opencode acp`.
- Criar o monorepo (workspaces, tsconfig base, Biome, Vitest, tsup), `.gitignore`, README esqueleto, `docs/DECISIONS.md`.
- **Aceite:** `pnpm install && pnpm lint && pnpm typecheck && pnpm test` passam (mesmo com testes vazios).

### Fase 1 — Spike ACP (CLI, sem UI)
- `scripts/spike.ts <agentId>`: spawn → `initialize` → (`authenticate` se exigido) → `session/new` → prompt "responda apenas: OK" → imprime eventos em streaming → testa `cancel` num prompt longo → encerra limpo.
- Ordem: **OpenCode** (nativo) → **Codex** → **Claude Code**. Pare entre cada um.
- **Aceite:** para cada agente, mostrar a saída real do spike; documentar atritos (login, flags, versões) em `DECISIONS.md`.

### Fase 2 — `core`
- Tipos da seção 5, schemas zod, protocolo WS (seção 6), reducer de eventos.
- **Aceite:** testes do core passando; exports limpos; zero dependência indevida.

### Fase 3 — `adapter-acp`
- Implementar `AgentAdapter` sobre o SDK ACP: spawn, initialize, sessões, prompt como `AsyncIterable`, permissões, cancel, stop, tradução de eventos.
- Agente ACP fake + testes; depois repetir o spike usando o adapter.
- **Aceite:** testes com agente fake passam; adapter funciona com OpenCode real.

### Fase 4 — `server`
- Config, registry, supervisor, sessions (fila), history JSONL, permissions, transport WS com token/Origin, `healthz`, `benjamim doctor`.
- **Aceite:** cliente WS de teste (script) conversa com o OpenCode via server; permissão aprovada/negada funciona; matar o agente gera `status: crashed` e restart controlado; Ctrl+C não deixa processos órfãos.

### Fase 5 — `ui` + playground
- Client WS, hooks, `ChatPanel` e peças, tema por CSS vars, playground Vite.
- **Aceite:** no navegador: escolher agente, conversar com streaming, ver tool calls/diffs, aprovar permissão, cancelar turno, recarregar a página e recuperar o histórico.

### Fase 6 — Codex e Claude Code no server + troca de agente
- Ligar os outros dois agentes no `agents.json`; implementar `switchAgent` (replay/summary/fresh) e o marcador no transcript e na UI.
- **Aceite:** conversar com OpenCode, trocar para Codex com `replay`, e o Codex demonstrar que recebeu o contexto; repetir com Claude Code.

### Fase 7 — Acabamento e reuso
- `docs/ARCHITECTURE.md` (diagrama, modelo de ameaça), `docs/ADDING_AN_AGENT.md`, README com "como usar `<ChatPanel>` em outro projeto" (exemplo mínimo copiável), exemplo `examples/minimal-embed`.
- Revisão de segurança contra a seção 10 (checklist no PR).
- **Aceite:** um projeto Vite novo, fora do monorepo, consegue instalar os pacotes localmente (`pnpm link`/`file:`) e ter um chat funcionando em menos de 20 linhas.

---

## 14. Definição de pronto (v1)

- [ ] OpenCode, Codex e Claude Code conversam via UI, com streaming.
- [ ] Permissões de ferramenta aparecem na UI e são respeitadas.
- [ ] Cancelar turno funciona nos três.
- [ ] Trocar de agente preserva contexto textual (replay).
- [ ] Reiniciar server/recarregar página não perde o histórico.
- [ ] Adicionar um agente ACP novo = só editar `agents.json`.
- [ ] Segurança da seção 10 verificada.
- [ ] Testes e lint passam; docs escritas.

---

## 15. Roadmap (NÃO implementar agora)

- Adapter `openai-compat` (Ollama, LM Studio) e adapter `command` genérico.
- Persistência em SQLite e busca no histórico.
- Multi-sessão em abas e agentes em paralelo (comparar respostas lado a lado).
- Anexos de imagem/arquivo na UI.
- Modo "orquestrador": um agente delegando a outro.
- Empacotar como app desktop (Tauri/Electron) e/ou web component (`<benjamim-chat>`).
- Publicação no npm sob o escopo escolhido (checar disponibilidade da org antes).

---

## 16. Riscos conhecidos

| Risco | Mitigação |
|---|---|
| Adapters ACP de Codex/Claude mudam de nome/versão | Fixar versões no `agents.json` de exemplo; `benjamim doctor` avisa |
| Login/auth de cada agente é diferente | `doctor` detecta e orienta; não tentar automatizar login na v1 |
| Agente trava ou fica mudo | Timeout configurável por turno + botão cancelar + restart do processo |
| Contexto perdido na troca de agente | Estratégias explícitas (seção 8) e aviso na UI |
| Gateway virar porta aberta para o PC | Seção 10 inteira; revisar antes de qualquer exposição além de loopback |
| SDK ACP muda tipos | Isolar tradução dentro do `adapter-acp`; `core` não importa o SDK |

---

**Comece pela Fase 0. Ao terminar, mostre o relatório do ambiente e o que criou, e pare.**
