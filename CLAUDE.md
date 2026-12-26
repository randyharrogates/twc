# twc

Frontend-only group-expense splitter. Groups of people log who paid for what,
assign per-item participants and a split rule, and see a minimal "who owes whom"
settlement. A multimodal chat assistant (Anthropic + OpenAI + any
OpenAI-compatible local server, pluggable via the `AgentClient` interface)
parses receipt photos and free-form notes into draft expenses that flow through
the existing `addExpense` pipeline.

Deployment target: **GitHub Pages** (static). Real providers ship as **BYO-key**
(user's own Anthropic / OpenAI API key, stored in their browser's `localStorage`),
or **BYO-server** for the `'local'` provider — point it at any OpenAI-compatible
chat-completions endpoint you run (Ollama, LM Studio, vLLM, llama.cpp). No
backend required; a Cloudflare Worker proxy is the documented escape hatch if a
shared-key mode is ever needed.

## Passphrase vault — the shared-origin mitigation

TWC is published under `randyharrogates.github.io`, which is shared with every other
GitHub Pages site under the same user — `localStorage` is origin-scoped, so a sibling
page can read `twc-v1`. To stop sibling pages from using a pasted API key, TWC
supports an opt-in session-scoped passphrase vault that encrypts
`settings.apiKeys.<provider>` at rest with AES-GCM-256, keyed by PBKDF2-SHA256
(600 000 iterations, 16-byte random salt). The derived `CryptoKey` lives only in
`KeyVault`'s private memory for the session; the passphrase itself is **never
persisted** — only the salt, iteration count, and an encrypted probe (stored on
`settings.vault`) so `unlock(passphrase)` can verify a candidate. Ciphertext is a
tagged string: `enc.v1.<iv>.<ct>`. The `'local'` provider's optional API key
flows through the same vault pipeline when set; when blank, no header is sent
and there's nothing for the vault to protect. The pattern uses the same PBKDF2-SHA256 + AES-GCM
parameters as a prior project. Files:
[`src/lib/crypto.ts`](src/lib/crypto.ts), [`src/lib/keyVault.ts`](src/lib/keyVault.ts),
[`src/components/SecurityPanel.tsx`](src/components/SecurityPanel.tsx),
[`src/components/UnlockDialog.tsx`](src/components/UnlockDialog.tsx).

## Stack

- Vite + React 19 + TypeScript
- Tailwind CSS v4 (via `@tailwindcss/vite`)
- Zustand (with `persist` middleware → `localStorage`)
- Vitest (`src/test/**`)
- Local models via any OpenAI-compatible endpoint (Ollama, LM Studio, vLLM,
  llama.cpp server) — see [`src/lib/llm/localClient.ts`](src/lib/llm/localClient.ts)
  and the README "Run with Ollama" section.

No backend, no auth, no network calls, no API keys in code.

## Money invariant — critical

Within a single currency, all amounts are stored as **integer minor units** (cents/yen/won). Floats are allowed only at:

1. The FX-conversion boundary in `src/lib/currency.ts`, which always ends in `Math.round` back to integer minor units.
2. The rate itself (`number` typed; user-entered).

Never do floating-point arithmetic on money anywhere else. Every proportional split must preserve `Σ shares === expense.amountMinor` via the largest-remainder method. Every settlement must satisfy `Σ balances === 0` (in base-currency minor units) — assert it and fail loudly on violation.

## Currencies

Supported set is the frozen 9-code allow-list in `src/lib/currency.ts`: `SGD, MYR, USD, KRW, JPY, TWD, EUR, GBP, THB`. The `CurrencyCode` union type enforces the allow-list at compile time. Do not hardcode currency codes, symbols, or decimals anywhere else — always read from `CURRENCIES`.

## Commands

```
npm run dev         # vite dev server (http://localhost:5173)
npm run build       # tsc -b && vite build
npm run test        # vitest run
npm run test:watch  # vitest (watch mode)
npm run lint        # eslint .
npm run verify      # build, then check the app in a browser (.claude/skills/verify)
```

Read before changing behaviour, look or data handling: [PRODUCT](docs/PRODUCT.md) · [DESIGN](docs/DESIGN.md) · [SECURITY](docs/SECURITY.md).

## Git & docs

- Conventional Commits (`feat:`, `fix:`, `refactor:`, `chore:`, `test:`, `docs:`). No Claude/Anthropic attribution.
- Keep every file under 40,000 characters; split when it grows.
- No committed API keys, ever.

## Directory rules

Each subdirectory has its own `CLAUDE.md` with local rules. Read the one closest to the file you're editing; parents are assumed read.

- [`src/CLAUDE.md`](src/CLAUDE.md)
- [`src/lib/CLAUDE.md`](src/lib/CLAUDE.md)
- [`src/lib/llm/CLAUDE.md`](src/lib/llm/CLAUDE.md)
- [`src/state/CLAUDE.md`](src/state/CLAUDE.md)
- [`src/components/CLAUDE.md`](src/components/CLAUDE.md)
- [`src/components/ui/CLAUDE.md`](src/components/ui/CLAUDE.md)
- [`src/components/chat/CLAUDE.md`](src/components/chat/CLAUDE.md)
- [`src/test/CLAUDE.md`](src/test/CLAUDE.md)

## `twc-agent/` — sibling project, stay out

[`twc-agent/`](twc-agent/) is a self-contained, local-only variant where
**Claude Code is the input surface** (no in-browser LLM, no API keys,
state lives as JSON files on disk). The intended workflow is:

```
cd twc-agent && claude
```

— so its own `twc-agent/CLAUDE.md`, skill, and slash commands load.

From this (parent) cwd, `twc-agent/` is out of scope:

- **Do not edit files under `twc-agent/`** unless the user explicitly
  asks you to work on it from the parent root. The expected cwd for
  `twc-agent/` work is `twc-agent/` itself; entering it from `..` breaks
  the sandbox property the user relies on.
- **Do not import from `twc-agent/`** into `src/`, or from `src/` into
  `twc-agent/`. The two codebases share domain concepts but no code; the
  subfolder was designed to be extractable.
- The one place the parent repo touches `twc-agent/` is the root
  `.gitignore`, which carries a `!twc-agent/.claude/` exception so the
  subfolder's skill and slash commands remain committed under the
  parent's blanket `.claude/` ignore.

## Skills

Repo-local skills in `.claude/skills/`:

- `qthink`              — ultra-deep plan-mode evaluation; absorbs the "read project docs" and "validate plan" steps
- `qcode`               — TDD implementation with lint/test/build gates
- `qcheck`              — skeptical senior-engineer review (folds function- and test-level checks)
- `qtest`               — validate test placement mirrors `src/**` under `src/test/`
- `review-function`     — Writing-Functions checklist applied to a function
- `review-test`         — Writing-Tests checklist applied to a test
- `add-split-mode`      — checklist for introducing a new `SplitMode`
- `add-llm-provider`    — checklist for wiring a real LLM provider behind `AgentClient`
- `commit`              — Conventional Commits helper (never commits without explicit instruction)

## Commands

Repo-local commands in `.claude/commands/`:

- `/qpullrequest <base-branch> [TRU-####]` — generate a PR body from `base-branch..HEAD`, saves to `pr_message.md`
- `/qchangelog [base-branch]` — generate a CHANGELOG entry from the branch diff, prepended to `CHANGELOG.md`

## Agents

Repo-local agents in `.claude/agents/`:

- `code-quality-reviewer` — skeptical senior-architect review of recent changes against TWC invariants

## Reference repositories — LLM / agent framework

**`/Users/randychan/git/claw-code` is TWC's LLM / agent framework of record.**

Any work that touches the `AgentClient` interface, adds a real provider, introduces
tool use, multi-turn conversation, streaming, or any agentic loop MUST:

1. Read claw-code's `README.md`, `PHILOSOPHY.md`, and the relevant module under
   `rust/crates/` or `src/` BEFORE designing the change.
2. Cite the specific claw-code files / sections that informed the design in the
   plan, commit message, and any design note.
3. Prefer claw-code patterns over local re-invention. If a pattern from claw-code
   clearly does not fit TWC's browser-only, frontend-only constraints, state that
   explicitly in the design note with the reason.

TWC's `AgentClient` interface (`src/lib/llm/agent.ts`) exposes a single turn-level
method: `sendTurn(AgentTurnRequest) → Promise<AssistantTurnResult>`. A turn yields
`blocks` (text + tool_use) and a `stopReason` (`end_turn` | `tool_use` | `max_tokens`);
the agentic loop `runTurn(RunTurnOpts)` in the same file iterates `sendTurn` calls,
dispatches tool executions, and emits `onPhase` events until `end_turn`. Anthropic,
OpenAI, and Local clients are wired via direct `fetch` calls (no SDK — matches
claw-code's `reqwest` usage and keeps the supply-chain surface small). Zod +
`zod-to-json-schema` generates strict JSON-Schema for both Anthropic `tool_use` and
OpenAI `response_format.json_schema.strict`. The OpenAI and Local clients share an
extracted `OpenAICompatClient` primitive (`src/lib/llm/openaiCompatClient.ts`); a
new OpenAI-compatible provider should be added as a thin preset around it rather
than a hand-rolled client.
