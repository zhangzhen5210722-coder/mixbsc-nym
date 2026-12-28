# MixBSC — Fail-Closed Nym Mixnet BNB Chain Wallet, Agent Proxy & Live Routing Verifier

> **BNB Chain Privacy Hackathon — Nym Track (`Network Privacy for Wallets, Apps and Agents`)**
> Live Workbench: https://zhangzhen5210722-coder.github.io/mixbsc-nym/
> Strict Browser CSP Enforcement Page: https://zhangzhen5210722-coder.github.io/mixbsc-nym/enforce.html

## Overview

Every ordinary BNB Chain / opBNB wallet exposes the user's residential IP address alongside every wallet address queried (`eth_getBalance`, `balanceOf`) and every signed transaction broadcast (`eth_sendRawTransaction`).

**MixBSC** embeds Nym's official browser WASM mixnet client (**`@nymproject/mix-fetch@3.1.2`** / **`@nymproject/mix-tunnel@0.3.7`**, running `smoltcp` + end-to-end `rustls` TLS inside an inlined Web Worker) directly in a static web app with zero centralized proxy server:

1. **Full BNB Stack Network Privacy:** Routes **BNB Smart Chain Mainnet (56)**, **opBNB L2 Mainnet (204)**, and **BSC Testnet (97)** JSON-RPC calls (balances, BEP-20 USDT/USDC, nonces, gas prices, and signed raw transaction broadcasts) through 3 Sphinx mixnet hops.
2. **Fail-Closed Leak Guard + Browser CSP Enforcement:** Installs Nym's official `window.fetch` + `XMLHttpRequest.prototype.open` startup trap (`FAIL_CLOSED = true`) AND ships a dedicated **`enforce.html`** carrying a strict `Content-Security-Policy` that omits `bsc-dataseed.binance.org` from `connect-src` — proving at the browser engine level that direct clearnet RPC fails while `mixFetch` succeeds over `wss:` + `blob:`.
3. **25s Mixnet Keep-Alive Heartbeat:** Prevents silent tunnel teardown from Nym's 60-second `CLIENT_MIXNET_INACTIVITY_TIMEOUT`.

---

## Required Nym Routing Report

### 1. Outbound Flow Classification (`MIXNET` vs. `CLEARNET` Exceptions)

| Outbound Destination | Route | Explanation |
|---|---|---|
| `https://bsc-dataseed.binance.org` | **MIXNET** | All BSC Mainnet wallet queries (`eth_blockNumber`, `eth_gasPrice`, `eth_getBalance`, BEP-20 `balanceOf`, `eth_getTransactionCount`, `eth_sendRawTransaction`) routed via `mixFetch`. |
| `https://opbnb-mainnet-rpc.bnbchain.org` | **MIXNET** | opBNB L2 Mainnet (Chain 204) JSON-RPC queries routed via `mixFetch`. |
| `https://data-seed-prebsc-1-s1.binance.org:8545` | **MIXNET** | BSC Testnet (Chain 97) RPC & raw tx broadcasting routed via `mixFetch`. |
| `https://api.ipify.org?format=json` | **MIXNET** *(+ explicit control)* | Positive source-IP proof via `mixFetch`; explicit clearnet control runs only on benchmark click to verify `clearIp !== mixIp`. |
| `https://validator.nymtech.net` | **CLEARNET EXCEPTION** | Mandatory `@nymproject/mix-tunnel` bootstrap BEFORE tunnel bring-up to fetch mixnet topology. Zero wallet/user data sent. |
| `wss://<dynamic-nym-entry-gateway>` | **ENCRYPTED TRANSPORT** | Encrypted Sphinx packet channel to dynamic Nym Entry Gateway (entry cannot read destination or `rustls` TLS payload). |
| `https://esm.sh/@nymproject/mix-fetch@3.1.2` | **CLEARNET EXCEPTION** | Static ESM + WASM module load prior to initialization; zero user or wallet identifiers transmitted. |

### 2. Live Measured Source-IP Comparison & 4-Flow Latency Report

Measured live via `@nymproject/mix-fetch@3.1.2` (`@nymproject/mix-tunnel@0.3.7`, tunnel cold start `14,425 ms`) — reproducible live in browser at https://zhangzhen5210722-coder.github.io/mixbsc-nym/ :

- **Positive Source-IP Echo Proof (`https://api.ipify.org?format=json`):**
  - Clearnet Source IP (residential last two octets masked): `122.61.***.***` (`SHA-256: 0xf1df3b95…35dc1b6f`)
  - Nym IPR Exit Gateway IP: **`185.100.84.194`** (`SHA-256: 0x05b8a81d…75c9acaa`)
  - **`sourceIpsDiffer === true`**
- **4-Flow Live Latency Comparison (Clearnet vs. Nym 3-Hop Mixnet):**

| Flow | Endpoint & Method | Clearnet | Nym 3-Hop Mixnet | Live Verified Output |
|---|---|---|---|---|
| **Flow 1: Source IP Echo** | `GET api.ipify.org?format=json` | `237 ms` | `12,541 ms` *(first cold TLS through IPR)* | `122.61.***.*** != 185.100.84.194` |
| **Flow 2: BSC Mainnet Head** | `POST bsc-dataseed.binance.org` (`eth_blockNumber`) | `931 ms` | `6,988 ms` | `Block #141,962,087 (0x8762b67)` |
| **Flow 3: BSC Wallet + USDT Read** | `POST bsc-dataseed.binance.org` (`eth_getBalance` + USDT `balanceOf`) | `154 ms` | **`840 ms`** *(warm smoltcp pool!)* | `0 BNB \| 0 USDT` (IP isolated) |
| **Flow 4: opBNB L2 Mainnet Head** | `POST opbnb-mainnet-rpc.bnbchain.org` (`eth_blockNumber`) | `868 ms` | `6,927 ms` | `opBNB #221,336,507 (0xd3153bb)` |

- **Bypass Detection & Enforcement Proof:**
  - Startup Leak Guard (`window.fetch` + `XMLHttpRequest.prototype.open`, `FAIL_CLOSED = true`) trapped **2/2** simulated bypass attempts (`window.fetch` to `bsc-dataseed.binance.org` and `XMLHttpRequest` to `opbnb-mainnet-rpc.bnbchain.org`), throwing `NymLeakGuardError`.
  - Strict Browser CSP (`enforce.html`) omits `bsc-dataseed.binance.org`, `opbnb-mainnet-rpc.bnbchain.org`, and `api.ipify.org` from `connect-src`: direct clearnet `fetch()` triggers a browser `securitypolicyviolation` and fails, while `mixFetch()` succeeds over `wss:` + `blob:` Web Worker!
- **What Destination RPC Nodes Still See:** RPC nodes no longer see the user's IP address, but still observe request timing, JSON-RPC payload contents, and queried wallet addresses (avoid querying multiple personal addresses back-to-back in one burst).

## License

MIT License — see [LICENSE](LICENSE).
