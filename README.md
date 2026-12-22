# smol-safe for Bittensor EVM

A small multisig app for Safe v1.4.1 on Bittensor EVM: chain 964 (mainnet) and chain 945 (testnet).
Owners sign the same Safe transaction off chain in their own wallets. When the signatures reach the
threshold, any connected account can execute the transaction.

This is a fork of [ourzora/smol-safe](https://github.com/ourzora/smol-safe). It is now a Next.js
app with a small server that stores proposals and signatures.

## Security model

- The app holds no private key. It does not sign on the server. Owners sign only in their own
  wallet (Rabby or MetaMask, with a Ledger or a Trezor behind it).
- The browser computes the safeTxHash from the stored transaction fields. It compares this hash
  with `Safe.getTransactionHash` on chain and with the stored hash. If they are not equal, the app
  disables Sign and Execute and shows a red error. A changed database row cannot change what an
  owner signs.
- Before execution, the browser recovers each stored signature again against its own hash. It
  checks that each signer is a current owner on chain. It drops a signature that fails.
- The server also checks each signature before it stores it: it recomputes the hash from the
  stored fields, compares it with `Safe.getTransactionHash`, recovers the signer, checks
  `isOwner`, and rejects a duplicate.
- A delegatecall (operation 1) is allowed only to MultiSendCallOnly. The gas refund fields
  (safeTxGas, baseGas, gasPrice, gasToken, refundReceiver) must be zero.
- One shared password protects all pages and API routes. The session is an HMAC-signed,
  httpOnly cookie. Failed logins are rate limited.

## Transaction format

- One call is sent as itself (operation 0).
- Two or more calls go through MultiSendCallOnly v1.4.1
  `0x9641d764fc13c8B624c04430C7356C1C7C8102e2` (operation 1). This is the protocol-kit
  `onlyCalls: true` path and the Safe Transaction Builder path.
- safeTxGas, baseGas and gasPrice are 0. gasToken and refundReceiver are the zero address.

You can create a proposal in three ways:

1. Type the calls (target, value in TAO, data).
2. Import a Safe Transaction Builder JSON batch (file or pasted text).
3. Open a URL with `targets`, `calldatas` and `values` (wei), joined with `|`, and an optional
   `nonce`. Example: `/safe/964/<safe>/new?targets=0x..|0x..&calldatas=0x..|0x..&values=0|0&nonce=21`.

## Proposal states

| State    | Meaning |
|----------|---------|
| pending  | The nonce is the Safe nonce. Confirmations are below the threshold. |
| queued   | The nonce is above the Safe nonce. Earlier nonces must execute first. |
| ready    | The nonce is the Safe nonce and the confirmations reach the threshold. |
| executed | The Safe emitted `ExecutionSuccess` for this safeTxHash. |
| stale    | The Safe nonce moved past this nonce and this hash did not execute. It can never execute. |

## How an owner signs

1. Open the proposal page. Check the target Safe, the chain, the nonce and each decoded call.
   The raw data of each call is always shown.
2. Compare the full safeTxHash with the hash in your batch file.
3. Click **Sign (EIP-712)**. The wallet sends `eth_signTypedData_v4`.
   - On a Ledger with blind signing, the device shows a domain hash and a message hash. They must
     be equal to the **EIP-712 domain hash** and **EIP-712 message hash** on the page.
   - On a Trezor, the device shows the typed data fields or the hashes, by model and firmware.
4. If your wallet cannot sign typed data, use **Sign the hash (personal_sign fallback)**. The
   device then shows the safeTxHash. The app stores this signature with v + 4, as the Safe needs.
5. **Approve on chain (approveHash)** is a fallback that costs gas. The app counts it with the
   off-chain signatures.

### Hardware wallet paths

These paths were not tested with a real device.

| Path | Expected |
|------|----------|
| Rabby + Ledger, EIP-712 | Works. Blind signing must be on in the Ethereum app; compare the two hashes. |
| MetaMask + Ledger, EIP-712 | Works. Same hash check. |
| Rabby + Trezor, EIP-712 | Expected to work. |
| MetaMask + Trezor, EIP-712 | Expected to work on Model T, Safe 3 and Safe 5. Model One may show only hashes. |
| Any of these, personal_sign fallback | Works. The device shows the 32-byte safeTxHash. |
| Any wallet, approveHash | Works. It is a normal contract transaction. |

## Run locally

Requirements: Node.js 22.13 or later (the app uses the built-in `node:sqlite`), and pnpm through
corepack.

```sh
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env.local   # then set APP_PASSWORD and SESSION_SECRET
pnpm dev
```

For a plain-HTTP run on a host other than localhost, set `COOKIE_SECURE=false`.

## Tests

```sh
pnpm test        # unit tests, including the golden safeTxHash vector
pnpm typecheck
```

The fork end-to-end test needs an Anvil fork of chain 964 with the Bittensor precompiles etched
(the test batch reads an oracle price). Start the fork, etch the precompiles, then run:

```sh
pnpm build
FORK_RPC=http://127.0.0.1:8556 pnpm e2e:fork
```

The test impersonates the Safe on the fork to change its owners. Never point `FORK_RPC` at a real
network.

## Deploy

The app builds to a Next.js standalone server. The repository has a Dockerfile.

```sh
docker build -t smol-safe .
docker run -p 3000:3000 -v smol-safe-data:/data \
  -e APP_PASSWORD=... -e SESSION_SECRET=... smol-safe
```

### Environment variables

| Name | Required | Description |
|------|----------|-------------|
| `APP_PASSWORD` | yes | The shared login password. |
| `SESSION_SECRET` | yes | HMAC key for the session cookie, 32 characters or more. Use `openssl rand -hex 32`. |
| `DB_PATH` | no | SQLite file. Default in Docker: `/data/smol-safe.sqlite`. |
| `COOKIE_SECURE` | no | Default `true`. Serve the app over HTTPS. |
| `RPC_URL_964`, `RPC_URL_945` | no | Server RPC. Default: the public keyless Bittensor RPC. A keyed URL here stays on the server. |
| `NEXT_PUBLIC_RPC_URL_964`, `NEXT_PUBLIC_RPC_URL_945` | no | Browser RPC when no wallet is on the chain. This value is public: never put a key here. Set it at build time. |

### Storage

- Mount a persistent volume at `/data`. The SQLite file holds the proposals and the signatures.
- Run one instance only. The login rate limit is in process memory, and SQLite is a local file.
- The storage code is behind the `Repository` interface in `src/lib/server/repository.ts`.
  A Postgres implementation can replace `SqliteRepository` without changes to the routes.

## Chains

| Chain | ID | Public RPC | Safe v1.4.1 |
|-------|----|------------|-------------|
| Bittensor EVM | 964 | `https://lite.chain.opentensor.ai` | All canonical contracts have code. |
| Bittensor EVM Testnet | 945 | `https://test.chain.opentensor.ai` | All canonical contracts have code, except the non-L2 singleton `0x41675C09...`. Safes there must use SafeL2. |
