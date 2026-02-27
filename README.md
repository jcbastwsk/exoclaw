# ExoClaw

Market intelligence, autonomous trading, and agent orchestration on [OpenFang](https://openfang.dev).

## What is this

ExoClaw is a unified platform that runs on the OpenFang agent OS. It combines:

- **Market Data Pro** — 24+ live data sources (crypto, prediction markets, DeFi, news, sentiment)
- **Custody** — HD wallets across 6 chains (ETH, Base, Polygon, Solana, Bitcoin, Tron)
- **DeFi Execution** — Keyless swaps via DEX aggregators, Aave V3 lending, cross-chain bridging
- **Trade Signals** — Signal parsing, risk enforcement, automated execution
- **Brain Orchestrator** — 60s tick loop managing EXO cluster health and agent coordination
- **Spacebot Memory** — Typed memory with graph edges and hybrid RRF search
- **13 autonomous agents** — Each with specific roles, data sources, and schedules

## Quick Start

```bash
# Install
curl -fsSL https://exoclaw.com/install.sh | sh

# Initialize (installs skills + agents into OpenFang)
exoclaw init

# Start
exoclaw start

# Quick market check
exoclaw market crypto
exoclaw wallet
exoclaw brain
```

## Architecture

```
ExoClaw (Tauri macOS app + CLI)
│
├── openfang (third-party daemon)
│   └── localhost:50051 — agent OS kernel
│
├── skills/              12 OpenFang-compatible skill packages
│   ├── market-data-pro    24+ live data sources
│   ├── custody            HD wallets (ETH, SOL, BTC, TRON)
│   ├── defi-execution     DEX swaps, lending, bridging
│   ├── trade-signals      Signal parsing + risk enforcement
│   ├── brain-orchestrator 60s tick, cluster health
│   ├── handoff            Agent-to-agent propagation
│   ├── moltbook           Social posting
│   ├── art-generator      Local SDXL generation
│   ├── spacebot-memory    Typed memory + graph + RRF search
│   ├── spacebot-compactor Context window management
│   ├── spacebot-cortex    Cross-agent awareness
│   └── message-coalescing Batch rapid-fire messages
│
├── agents/              13 agent TOML configs
│   ├── loverhorse         Personal bot, absolute authority
│   ├── arthur             CEO
│   ├── brain              Trading engine
│   └── ...
│
├── app/                 Tauri macOS app
└── cli/                 exoclaw CLI wrapper
```

## Skills

Each skill is an OpenFang-compatible package with `skill.toml`, `index.js`, and `package.json`. Install with:

```bash
openfang skill install ./skills/market-data-pro
```

## Agents

Agent configs are TOML files installed to `~/.openfang/agents/`. Each defines model, schedule, data sources, tools, and system prompt.

## Requirements

- macOS 13+
- Node.js 20+
- OpenFang daemon
- EXO cluster (optional, for local inference)

## License

MIT
