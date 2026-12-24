# smol-safe for Bittensor EVM

## Divergence from ourzora/smol-safe

This branch is a rewrite on a fork. It is not a small patch.

- **Original:** a static Vite app. It uses protocol-kit, collects approvals on chain with
  approveHash only, and supports many chains.
- **This branch:** a Next.js app with a server, a SQLite store for proposals and signatures, and a
  shared password. Owners sign off chain with EIP-712, and approveHash is a fallback. The hashing
  is our own viem code (protocol-kit and ethers are removed). Only Bittensor EVM 964 and 945 are
  supported. A branding config sets the name, the images and the colors.

| Area | Status |
|------|--------|
| View a Safe, owners, threshold, nonce | Kept |
| New proposal, URL query format, edit signers | Kept, rewritten |
| Transaction hashing and MultiSend encoding | Changed: own viem code, MultiSendCallOnly only |
| Approvals | Changed: EIP-712 off-chain signatures first, approveHash as a fallback |
| Storage, login | New: SQLite, shared password, session cookie |
| Transaction Builder import, hash panels, cast commands, branding | New |
| Create Safe, the multi-chain list, protocol-kit, ethers, Vite | Removed |

Security model in short:

1. The server holds no keys and never signs.
2. The browser recomputes every hash and checks it on chain before each sign and execute.
3. Signers must compare the hash on the device with an independent source, not with this app only.

Upstream changes will not merge cleanly into this branch. The last upstream merge is commit
`ac5d1ef`.

## About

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
- Each confirmation used for execution is bound to the checked safeTxHash: an EIP-712 or
  personal_sign signature, or `approvedHashes` on chain. The app never counts the account that
  sends execTransaction by itself, and it does not use that account's own approveHash, because
  the Safe accepts both for the sender with any hash. So an owner at threshold 1 must sign first.
  Right before it sends, the page reads the Safe nonce again and stops if it changed. This
  prevents a second execution of the same calls at a later nonce.
- A delegatecall (operation 1) is allowed only to MultiSendCallOnly. The gas refund fields
  (safeTxGas, baseGas, gasPrice, gasToken, refundReceiver) must be zero.
- After login, the app returns to the page that sent the user to login (the `next` query
  parameter). It accepts only a same-origin path: one leading `/`, no `//`, no backslash, no
  control character, also after percent decoding, and not `/login` or `/api/`. Anything else
  goes to `/`.
- One shared password protects all pages and API routes. The session is an HMAC-signed,
  httpOnly cookie. Login attempts are limited to 5 for each client in 15 minutes. One client
  at its limit does not block other clients. A limit is never removed before it expires: when
  the limiter is full, a new client is refused.
- The server does not start if `APP_PASSWORD`, `SESSION_SECRET` or `APP_ORIGIN` is missing, or
  in production without `TRUSTED_IP_HEADER` (unless `ALLOW_SHARED_LIMIT=1`).
- Each POST (login and logout too) must have an `Origin` header equal to `APP_ORIGIN` and the
  media type `application/json`.
- The proxy checks the session and the origin. Each API route handler checks them again, so a
  proxy bypass does not expose the API.
- The proposal creator is verified only if the creator signed a message with the chain, the
  Safe and the safeTxHash. Without that signature, the page shows the creator as an
  "unverified claim".
- Limits: 1 MB for each request body (4 KB for login and signatures), 20 new proposals for each
  client in an hour, 120 API reads for each client in a minute, 50 open proposals for each Safe,
  100 list rows for each page, 8 server RPC requests at the same time and 64 in the queue. When
  the queue is full, the API returns 503. An API request has 25 seconds. After that, or when the
  client goes away, its RPC work that has not started is dropped. Parallel requests share one
  scan for an execution log. A proposal nonce can be at most 10 above the Safe nonce. A
  proposal that no owner signs in 7 days expires and frees its slot.
- A current owner, or the creator if the creator signed the proposal, can cancel a proposal. To
  cancel, the person signs a message with the chain, the Safe and the safeTxHash. Cancel stops
  new signatures in this app and frees the slot. It does not make the signatures that exist
  invalid on chain: only a Safe transaction at the same nonce does that.
- An unexpected error returns `internal error` with an incident id. The server log has the
  incident id and the error with URLs and credentials removed.

## Verify without trusting this server

The app server sends the page code, the stored proposal and the hashes on the page. If an
attacker controls the server, the attacker can change all of them. Thus the checks in the
browser protect against a changed database, but not against a changed server.

Do not use the page as your only source of the hash. Before you approve on the device:

1. Get the expected safeTxHash from an independent channel: the batch file and its hash from the
   proposer's own tooling, sent by a channel that is not this app.
2. Or compute the hash yourself on your own machine. The proposal page shows Foundry `cast`
   commands with the exact arguments of the proposal. Compare the arguments with the batch file,
   then run the commands against a public RPC:
   - `getTransactionHash(...)` gives the safeTxHash.
   - `domainSeparator()` gives the EIP-712 domain hash.
   - The last 32 bytes of `encodeTransactionData(...)` give the EIP-712 message hash.
3. Compare the hash on the device with the hash from step 1 or step 2:
   - A Ledger in blind EIP-712 mode shows the domain hash and the message hash.
   - With the personal_sign fallback, the device shows the safeTxHash.
4. If a hash is different, do not sign. Tell the other signers.

The Safe threshold still applies: an attacker who controls the server must also get the
threshold number of owners to sign the wrong hash.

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
| cancelled | An owner or the verified creator cancelled it in this app. |
| expired  | No owner signed it in 7 days. |

## How an owner signs

1. Open the proposal page. Check the target Safe, the chain, the nonce and each decoded call.
   The raw data of each call is always shown. A 1e18 mantissa (collateral factor, liquidation
   threshold, reserve factor, fees) shows as a decimal, for example 0.25. A cap or a transfer
   amount shows in token units, scaled by the decimals the browser reads on chain (for a cap,
   the market's `underlying()`). If a read fails, the value stays raw and says so. Each raw value
   shows on hover or with **Show raw values**.
2. Compare the full safeTxHash with the hash in your batch file.
3. Click **Sign (EIP-712)**. The wallet sends `eth_signTypedData_v4`.
   - On a Ledger with blind signing, the device shows a domain hash and a message hash. They must
     be equal to the **EIP-712 domain hash** and **EIP-712 message hash** on the page.
   - On a Trezor, the device shows the typed data fields or the hashes, by model and firmware.
4. If your wallet cannot sign typed data, use **Sign the hash (personal_sign fallback)**. The
   device then shows the safeTxHash. The app stores this signature with v + 4, as the Safe needs.
5. **Approve on chain (approveHash)** is a fallback that costs gas. The app counts it with the
   off-chain signatures, but not when the same owner then sends execTransaction.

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

The app end-to-end test needs no chain. It starts the built app on port 3100 (`E2E_APP_PORT`)
and checks the login redirect (`next`) and the `SAFES` links on the home page:

```sh
pnpm build
pnpm e2e:app
```

The fork end-to-end test needs an Anvil fork of chain 964 with the Bittensor precompiles etched
(the test batch reads an oracle price). Start the fork, etch the precompiles, then run:

```sh
pnpm build
FORK_RPC=http://127.0.0.1:8556 pnpm e2e:fork
```

The test impersonates the Safe on the fork to change its owners. Never point `FORK_RPC` at a real
network.

### Differential fuzz (fork only)

`e2e/fuzz.e2e.test.ts` compares the app code with the real Safe v1.4.1 contracts on the fork. It
deploys test Safes and does not need the precompiles. It is not part of CI.

```sh
FORK_RPC=http://127.0.0.1:8556 FUZZ_SEED=20261222 FUZZ_RUNS=1000 pnpm fuzz:fork
```

| Property | What must be equal |
|----------|--------------------|
| Hash | App safeTxHash, domain hash and encoded data = `getTransactionHash`, `domainSeparator`, `encodeTransactionData`, for random fields. |
| MultiSend | Encode then decode gives the same 1 to 20 calls. A random batch executed on chain makes exactly those calls, in order. |
| Signatures | The app says "executable" exactly when `checkNSignatures` accepts. Each stored signature is valid in the app exactly when it is valid on chain. Mixes include EIP-712, eth_sign, approveHash, non-owners, duplicates, wrong hash, wrong v. |
| Decode | A decoded call always has the selector and the bytes of the raw data, also with a hostile 4byte answer. |

The results (seeds and counts) go to `e2e-out/fuzz-results.txt`. To replay a failure, run again
with the same `FUZZ_SEED`.

## Deploy

The app builds to a Next.js standalone server. The repository has a Dockerfile.

```sh
docker build -t smol-safe .
docker run -p 3000:3000 -v smol-safe-data:/data \
  -e APP_PASSWORD=... -e SESSION_SECRET=... -e APP_ORIGIN=https://safe.example.org \
  -e TRUSTED_IP_HEADER=x-real-ip smol-safe
```

### Environment variables

| Name | Required | Description |
|------|----------|-------------|
| `APP_PASSWORD` | yes | The shared login password. |
| `SESSION_SECRET` | yes | HMAC key for the session cookie, 32 characters or more. Use `openssl rand -hex 32`. |
| `APP_ORIGIN` | yes | The public origin of the app, for example `https://safe.example.org`. Each POST must have this `Origin`. |
| `TRUSTED_IP_HEADER` | yes, behind a proxy | A header that your reverse proxy sets and clients cannot set, for example `x-real-ip` or `cf-connecting-ip`. For `x-forwarded-for` the app uses the right-most entry. Without it, all clients share one login limit, and in production the server refuses to start. |
| `ALLOW_SHARED_LIMIT` | no | Set to `1` to start in production without `TRUSTED_IP_HEADER` and accept one shared limit. |
| `RPC_MAX_CONCURRENCY` | no | Server RPC requests at the same time. Default 8. |
| `RPC_MAX_QUEUE` | no | Server RPC requests that can wait. When full, the API returns 503. Default 64. |
| `DB_PATH` | no | SQLite file. Default in Docker: `/data/smol-safe.sqlite`. |
| `COOKIE_SECURE` | no | Default `true`. Serve the app over HTTPS. |
| `RPC_URL_964`, `RPC_URL_945` | no | Server RPC. Default: the public keyless Bittensor RPC. A keyed URL here stays on the server. |
| `SAFES` | no | Known Safes for the home page: comma-separated `chainId:address:label`, for example `964:0x<address>:SECURE,945:0x<address>:TEST`. The chain must be 964 or 945; a mixed-case address must have a valid checksum; the label has 1 to 64 characters, with no `:` or `,`. A bad entry is skipped with a warning in the server log; at most 50 entries. The server reads it on each request. |
| `NEXT_PUBLIC_RPC_URL_964`, `NEXT_PUBLIC_RPC_URL_945` | no | Browser RPC when no wallet is on the chain. This value is public: never put a key here. Set it at build time. |

### Branding

The branding config is `src/branding.config.ts`. It has two presets: `default` (the plain look)
and `forge` (Forge name, logo, colors, and a favicon set that is the Forge icon with its colors
swapped, so it reads as Forge but as another app). The images are in `public/branding/`.

The server reads the branding env vars on each request. To change them, restart the app. You do
not need to rebuild. The Docker image sets `BRANDING=forge`.

| Name | Description |
|------|-------------|
| `BRANDING` | Preset: `default` or `forge`. |
| `BRANDING_APP_NAME` | App name in the header and the page title. |
| `BRANDING_ENV_LABEL` | Small label in the header, for example `Forge 964 mainnet`. |
| `BRANDING_LOGO`, `BRANDING_FAVICON`, `BRANDING_ICON`, `BRANDING_APPLE_ICON` (180x180 PNG for the iOS home screen) | Paths under `/branding/` (the folder `public/branding/`) that end in `.svg`, `.png`, `.ico` or `.webp`, for example `/branding/forge/logo.svg`. No `//`, scheme or query. |
| `BRANDING_SCHEME` | `auto`, `light` or `dark`. |
| `BRANDING_BACKGROUND`, `BRANDING_SURFACE`, `BRANDING_ACCENT`, `BRANDING_ACCENT_TEXT`, `BRANDING_TEXT`, `BRANDING_MUTED`, `BRANDING_BORDER` | CSS colors: `#rrggbb` or `rgb(...)`. |

The app refuses a value that is not a color or not a local path. Branding cannot change the
red, amber and green warning colors. The hash panels, the transaction fields and the warnings
use fixed text and background colors for each scheme, so branding cannot hide them.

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
