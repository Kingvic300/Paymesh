# Paymesh relayer

OpenAI-compatible gateway in front of on-chain sessions. Any OpenAI client works with a base URL and
a key.

```sh
cp relayer/.env.example relayer/.env       # every setting is documented there
cd relayer && node --env-file=.env --import tsx src/server.ts
```

## Upstream providers

`PROVIDERS_FILE` routes each model to an OpenAI-compatible provider (see `providers.example.json`);
the file names the environment variable holding each key, never the key itself. For one provider,
`UPSTREAM_BASE_URL`, `UPSTREAM_API_KEY`, and `UPSTREAM_MODELS` work instead. Every model must be
registered on-chain, where its price lives. With no provider, a mock answers on localnet only;
elsewhere the relayer refuses to start unless `ALLOW_MOCK_PROVIDER=1`.

OpenRouter serves one model from many hosts at different prices, so it is told to skip any host that
charges more than the model's on-chain price.

## API

| Route | Auth | |
|---|---|---|
| `GET /health` | none | liveness and the relayer's signer address |
| `GET /v1/models` | none | registered models with raw on-chain rates |
| `POST /v1/chat/completions` | API key | OpenAI chat, `stream: true` for SSE, tool calls passed through |
| `GET /v1/session/current` | API key | cap, pending usage, remaining, expiry |
| `GET /v1/session/requests` | API key | served requests, newest first (`?limit=`, max 200) |
| `POST /v1/session/close` | API key | settle now and release the unused reservation |
| `POST /v1/keys` | wallet | create a key bound to one session; shown once |
| `GET /v1/keys` | wallet | list your keys |
| `PATCH /v1/keys/:id` | wallet | set the default `max_tokens` |
| `DELETE /v1/keys/:id` | wallet | revoke |
| `GET /v1/sessions` | wallet | your sessions with per-model usage and settlement status |
| `GET /v1/sessions/:address/requests` | wallet | a session's request log |
| `POST /v1/sessions/:address/close` | wallet | settle a session without its key |
| `POST /v1/topups` | wallet | open a Klyro payment for `{ "amount": "10" }` USDC |
| `GET /v1/topups` | wallet | your top-ups, newest first |
| `POST /v1/topups/:id/check` | wallet | check one now instead of waiting for the worker |
| `POST /v1/klyro/webhook` | Klyro signature | prompts a check; the payment is always read back from Klyro |

API keys are sent as `Authorization: Bearer brk_live_...`. Wallet routes take `X-Paymesh-Address`,
`X-Paymesh-Timestamp` (within 5 minutes), and `X-Paymesh-Signature`, a base58 Ed25519
signature over:

```
Paymesh API request
Address: <address>
Method: <METHOD>
Path: <path>
Timestamp: <timestamp>
```

Errors use the OpenAI envelope `{ "error": { "message", "type", "code" } }`. Responses carry
`X-Paymesh-Charge` and `X-Paymesh-Remaining`; for streams the final usage chunk has the charge.

## Billing

- A key is bound to one session, so a leaked key can spend at most that session's cap.
- Each request's `max_tokens` is clamped to what the session can still afford, priced at the higher
  of the current and any pending rate, and that maximum is held while the request is in flight.
- Several relayer processes can share one hosted database (`TURSO_DATABASE_URL`). Holds, chat limits, the
  request rate and settlement claims are single statements there, so two of them cannot promise the same money
  or settle the same session. A hold left by a process that died lapses after 15 minutes.
- Usage is written to the database before the response ends. An aborted stream bills what was delivered.
- The worker submits raw token counts only. A session settles once: when closed, at
  `SETTLE_THRESHOLD_BPS` of its cap, or within `SETTLE_BEFORE_EXPIRY_SECS` of expiry.

## Klyro top-ups

Off unless every `KLYRO_*` variable is set. The user pays USDC on Stellar in the Klyro popup. When Klyro
reports it paid, the treasury keypair sends the same USDC on Solana to the user's own wallet, and they
deposit it themselves. The transfer's signature is stored before it is sent, so a crash cannot pay twice.

The operator holds the money between those two transfers, and has to keep the treasury funded: with an
empty treasury, paid top-ups wait and are retried. The relayer asks Klyro which network it runs on and
refuses to open a payment on Stellar mainnet while Paymesh runs on devnet or localnet.

## Security

- Prompts and replies are never logged or stored; the request log keeps model, tokens, charge, key
  name, and a coarse client label.
- Exception text is never returned. RPC URLs and upstream keys are redacted from logged errors, and
  configuration errors never echo the supplied values.

```sh
pnpm -C relayer test    # offline, against the mock provider and an in-memory chain
```
