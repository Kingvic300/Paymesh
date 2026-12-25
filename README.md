# Paymesh

Self-custodial stablecoin payments for AI inference on Solana.

AI providers sell non-refundable credits behind an international card. Paymesh keeps your USDC or
USDT in a vault PDA only you can withdraw from. You lock a capped budget into a session, point any
OpenAI-compatible tool (OpenCode, Cline, the OpenAI SDKs) at the relayer, and the program bills
exact token usage at on-chain rates. Whatever a session does not spend goes back to your vault.

## Devnet deployment

| | |
|---|---|
| Program ID | [`HUjejXGAtBHwRrXAN8MbfxNJ9oAA6MiJoZeRQ38mZV7d`](https://explorer.solana.com/address/HUjejXGAtBHwRrXAN8MbfxNJ9oAA6MiJoZeRQ38mZV7d?cluster=devnet) |
| Relayer signer | `E1MQdyCGf3YkDAK882RtHUxMBrgFQSvuZe6ATM1prknV` |
| USDC (Circle devnet) | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |
| Models | 18, [listed below](#models-on-devnet) |

## Models on devnet

Dollars per million tokens. A session holds up to 8 of them.

| Model | Input | Output |
|---|---|---|
| `deepseek-v3` | 0.27 | 1.10 |
| `llama-3.3-70b` | 0.59 | 0.79 |
| `claude-haiku-5.5` | 0.10 | 0.50 |
| `gemini-3.1-flash-lite-image` | 0.25 | 30.00 |
| `gpt-6-luna` | 0.10 | 0.50 |
| `claude-sonnet-5.6` | 2.00 | 10.00 |
| `gemini-3.8-flash` | 0.82 | 4.12 |
| `qwen4-max` | 1.43 | 4.28 |
| `gpt-6.2-sol` | 2.00 | 10.00 |
| `claude-opus-5.6` | 4.00 | 20.00 |
| `gemini-4-hydrogen` | 1.50 | 7.50 |
| `grok-4.7` | 2.00 | 6.00 |
| `deepseek-v4.1-flash` | 0.30 | 1.20 |
| `mistral-large-4` | 0.70 | 2.10 |
| `kimi-k3.1-pro` | 2.00 | 10.00 |
| `glm-5.4` | 1.40 | 4.40 |
| `minimax-m4` | 0.80 | 3.10 |
| `gpt-6.1-terra` | 1.00 | 5.00 |

## Architecture

```mermaid
flowchart LR
    subgraph Client
        W[Web dashboard<br/>React + Wallet Standard]
        C[br CLI]
        T[OpenCode, Cline,<br/>any OpenAI client]
    end
    subgraph Solana
        P[Paymesh program<br/>Anchor 1.2]
    end
    R[Relayer<br/>Hono + SQLite or Turso]
    U[Upstream models<br/>OpenRouter, DeepSeek]

    W -- deposit, withdraw,<br/>open and reclaim sessions --> P
    C -- same instructions --> P
    W -- wallet-signed:<br/>keys, history, close --> R
    T -- API key:<br/>/v1/chat/completions --> R
    R -- forwards prompts --> U
    R -- settle_session_usage<br/>raw token counts --> P
```

- **Program** (`programs/paymesh`) holds all funds and enforces every money rule: vault balances,
  session caps, model prices, who may settle, and where payouts go.
- **Relayer** (`relayer`) is an OpenAI-compatible gateway. It checks each API key against an open
  session, holds the worst-case cost of each request in flight so concurrent requests cannot
  overspend, forwards to the upstream model, records token usage, and settles on-chain.
- **Web** (`web`) and **CLI** (`cli`) sign every transaction with the user's wallet. They share a
  `@solana/kit` client generated from the IDL with Codama (`client`).

### Session lifecycle

```mermaid
sequenceDiagram
    actor User
    participant P as Program
    participant R as Relayer
    participant U as Upstream model

    User->>P: deposit(amount)
    User->>P: open_session(cap, duration, models, relayer)
    Note over P: vault.total_reserved += cap
    User->>R: create API key for the session (wallet-signed)
    loop Each request
        User->>R: chat completion (API key)
        R->>R: hold worst-case cost against the cap
        R->>U: forward
        U-->>R: reply + token usage
        R-->>User: reply, cost header
    end
    User->>R: close session
    R->>P: settle_session_usage(per-model token counts)
    Note over P: charge = tokens x on-chain rate, rejected if above the reservation<br/>provider paid, rest released, session closed
    User->>P: withdraw(available)
    Note over User,P: If the relayer never settles,<br/>reclaim_expired_session releases the full reservation
```

### Accounts

| Account | Seeds | Holds |
|---|---|---|
| `Config` | `["config"]` | authority, provider (payout wallet), treasury, fee bps, price timelock, pause flag |
| `Model` | `["model", model_id u16 LE]` | prompt and completion rate, pending rate and when it takes effect, active flag |
| `Vault` | `["vault", owner, mint]` | balance, total reserved by open sessions, monotonic session counter |
| `Session` | `["session", vault, session_id u64 LE]` | payer vault, beneficiary, relayer, reserved amount, expiry, up to 8 allowed model ids |

Tokens sit in the vault PDA's associated token account. Both SPL Token and Token-2022 mints work.

### Instructions

| Instruction | Signer | Effect |
|---|---|---|
| `initialize_config` | upgrade authority | one-time setup of authority, provider, fee, and timelock |
| `register_model` | config authority | adds a model and its rates |
| `update_model_price` | config authority | decreases apply now; increases wait out the timelock |
| `initialize_vault` | user | creates the vault for one mint |
| `deposit` | user | moves tokens into the vault |
| `withdraw` | user | moves out at most `balance - total_reserved` |
| `open_session` | user | reserves a cap for one relayer, a set of models, and a duration of 60 s to 7 days, or no expiry (duration 0) |
| `end_session` | user | brings expiry forward to 24 hours from now, so a session with no expiry can be reclaimed if its relayer disappears |
| `settle_session_usage` | the session's relayer | prices raw token counts per model, pays the provider, releases the rest, closes the session |
| `reclaim_expired_session` | user | after expiry, releases an unsettled reservation and closes the session |

Every instruction that changes state emits an event.

### Invariants

1. `vault.balance >= vault.total_reserved` after every instruction; withdraw can only move the difference.
2. The charge is computed on-chain from raw token counts. The relayer never submits an amount.
3. `charge <= session.reserved_amount`, checked before any transfer.
4. Payouts go only to the provider's token account recorded in `Config`.
5. Only `session.relayer` can settle a session, and settling closes it, so it cannot be billed twice.
6. Session ids come from a monotonic counter, so a session PDA is never reused.
7. All balance math is checked; prices are computed in `u128`.

Pricing, in base units per 1,000,000 tokens, rounded down:

```
charge = (prompt_tokens * prompt_rate + completion_tokens * completion_rate) / 1_000_000
```

### Trust boundary

The program enforces the most a session can spend, the rate per token, which models can be billed,
which relayer may settle, where the payout goes, and that unspent funds return to the user. The
relayer is trusted for the token counts it reports and for which model actually served a request;
neither is verified on-chain. A dishonest relayer can overstate usage only up to the session's cap.

Not built yet: the protocol fee (stored in `Config`, not deducted, so the provider receives the full
charge), sponsor vaults with delegated allowances, settlement escrow with disputes, and an
instruction to toggle the pause flag.

## Repository

| Path | |
|---|---|
| `programs/paymesh` | Anchor program: `state/`, one handler per file in `instructions/` |
| `tests` | LiteSVM integration tests for the program |
| `client` | Codama-generated `@solana/kit` client plus model-account and auth helpers |
| `relayer` | OpenAI-compatible gateway and settlement worker ([API](relayer/README.md)) |
| `cli` | `br`, the command-line wallet ([commands](cli/README.md)) |
| `web` | landing page, and the app at `#/overview`: vault, sessions, API keys with client setup, activity calendar, playground. It opens in the light theme, and the switch to dark is remembered. Klyro top-ups stay off until configured (see `relayer/README.md`) |
| `scripts` | devnet deploy and seed |
| `deployments` | per-cluster program id, mints, models, and relayer |

## Tests

![Program, relayer, and CLI tests passing](assets/tests-passing.png)

```sh
anchor build --arch v3 && cargo test   # program: 196 LiteSVM tests
pnpm typecheck && pnpm test            # relayer: 165 tests, CLI: 27 tests
```

CI runs both on every pull request.

## Deploy to Vercel

One Vercel project serves the site and the relayer from the same address. `vercel.json` runs
`scripts/build-vercel.mjs`, which builds the site and bundles the relayer into one function.

1. Import the repository into Vercel. The root directory can be the repository or `web`; leave the
   other build settings as they are.
2. Create a [Turso](https://turso.tech) database, on its own or through Vercel's integration. Functions
   have no disk, so keys, usage and holds live there. Put it in the same region as the function.
3. Set the variables listed in `.env.vercel.example`, then deploy. `/health` lists the models when it works.

Run one relayer per signer: two databases cannot see each other's usage. Stop a local relayer that uses the
same keypair, and create API keys again, since they are in the old database.

Settlement runs after a reply that reaches the threshold, when a session is closed, and in rounds at most
once a minute while the site or API is in use. With no visitors only the daily cron job is left, so a session
with an expiry can lapse unbilled: its owner gets the full reservation back and the operator is not paid. On a
Vercel plan that allows it, change the schedule in `vercel.json` to `* * * * *`; otherwise have any
scheduler request `/api/cron` with `Authorization: Bearer <CRON_SECRET>` every few minutes.

Vercel limits a request to 4.5 MB and a reply to 5 minutes on its free plan.

## Run locally

Requires Anchor 1.2.0, Solana CLI 3.1.x, Rust 1.98.1, Node.js 22+, and pnpm 11.

```sh
pnpm install --frozen-lockfile
anchor build --ignore-keys --arch v3

# Local keypairs; skip any you already have.
mkdir -p keys
for k in devnet-deployer relayer demo-user; do solana-keygen new --no-bip39-passphrase -s -o keys/$k.json; done

# The validator funds the deployer and clones the devnet USDC mint the seed script expects.
solana-test-validator --reset --mint "$(solana-keygen pubkey keys/devnet-deployer.json)" \
  --url devnet --clone 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU \
  --upgradeable-program HUjejXGAtBHwRrXAN8MbfxNJ9oAA6MiJoZeRQ38mZV7d target/deploy/paymesh.so keys/devnet-deployer.json

# In a second terminal: fund the relayer, seed, then start the relayer and the web app.
solana airdrop 10 "$(solana-keygen pubkey keys/relayer.json)" --url localhost
DEPLOYMENT=deployments/localnet.json RPC_URL=http://127.0.0.1:8899 pnpm seed:devnet
(cd relayer && CLUSTER=localnet RELAYER_KEYPAIR=../keys/relayer.json node --import tsx src/server.ts)
pnpm -C web dev                        # http://127.0.0.1:5173
```

Keypairs live in `keys/`, which is git-ignored. Devnet builds use `--arch v3` because devnet no
longer accepts programs built for older SBPF versions. `--ignore-keys` skips the check that the program keypair matches `declare_id`, since
that keypair is not in git.
