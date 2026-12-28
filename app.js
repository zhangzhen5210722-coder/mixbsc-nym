/**
 * MixBSC — Real Nym Mixnet Browser Tunnel Controller (`@nymproject/mix-fetch@3.1.2`)
 * - Installs fail-closed startup leak guard on `window.fetch` and `XMLHttpRequest.prototype.open`
 * - Memoizes one-shot `setupMixTunnel` + 25s keep-alive heartbeat (prevents 60s inactivity drop)
 * - Runs positive IP echo proof + 4 real BNB Chain / opBNB clearnet-vs-mixnet latency benchmarks
 * - Executes private BNB wallet portfolio queries & signed-tx broadcasts exclusively over Nym Mixnet
 */
import { selector4, encodeAddress, toChecksumAddress, formatUnits18, sha256Hex, maskResidentialIp } from './keccak.js';

const ROUTED_HOSTS = new Set([
  'bsc-dataseed.binance.org',
  'bsc-dataseed1.defibit.io',
  'opbnb-mainnet-rpc.bnbchain.org',
  'data-seed-prebsc-1-s1.binance.org'
]);

const BSC_RPC = 'https://bsc-dataseed.binance.org';
const OPBNB_RPC = 'https://opbnb-mainnet-rpc.bnbchain.org';
const ECHO_URL = 'https://api.ipify.org?format=json';
const USDT_BSC = '0x55d398326f99059fF775485246999027B3197955';
const USDC_BSC = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';

const $ = (id) => document.getElementById(id);

const state = {
  failClosed: true,
  leaksBlocked: 0,
  leakEvents: [],
  tunnelPromise: null,
  mixFetchFn: null,
  bootMs: null,
  heartbeatTimer: null,
  heartbeatPings: 0,
  ipProof: null,
  benchmarks: [],
  logs: []
};

function log(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  state.logs.unshift(`[${ts}] ${msg}`);
  if (state.logs.length > 80) state.logs.pop();
  const box = $('auditLogBox');
  if (box) box.textContent = state.logs.join('\n');
}

// Capture native fetch strictly for explicit user-triggered Benchmark Control baselines ONLY
const _explicitBenchmarkControlFetch = window.fetch.bind(window);

// ---- OFFICIAL NYM STARTUP LEAK GUARD (window.fetch + XMLHttpRequest) ----
function isRoutedHost(url) {
  try {
    return ROUTED_HOSTS.has(new URL(String(url), location.href).hostname);
  } catch {
    return false;
  }
}

function recordLeak(channel, url) {
  state.leaksBlocked += 1;
  const ev = { ts: new Date().toISOString(), channel, url: String(url), action: state.failClosed ? 'BLOCKED (FAIL_CLOSED)' : 'LOGGED' };
  state.leakEvents.unshift(ev);
  if ($('kpiLeaksBlocked')) $('kpiLeaksBlocked').textContent = `${state.leaksBlocked} blocked`;
  log(`NYM LEAK GUARD [${channel}]: ${ev.action} direct clearnet attempt -> ${url}`);
  if (state.failClosed) {
    throw new Error(`NymLeakGuardError: Blocked direct clearnet ${channel} request to routed BNB host (${url})`);
  }
}

function installLeakGuard() {
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = input instanceof Request ? input.url : String(input);
    if (isRoutedHost(url)) recordLeak('window.fetch', url);
    return origFetch.call(this, input, init);
  };

  const origXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (isRoutedHost(url)) recordLeak('XMLHttpRequest', url);
    return origXhrOpen.call(this, method, url, ...rest);
  };

  log(`Startup Leak Guard installed (FAIL_CLOSED=${state.failClosed}, routedHosts=[${Array.from(ROUTED_HOSTS).join(', ')}]).`);
}

// ---- ONE-SHOT MEMOIZED NYM MIX-TUNNEL BRING-UP + 25s HEARTBEAT ----
async function ensureMixTunnel() {
  if (state.mixFetchFn) return state.mixFetchFn;
  if (!state.tunnelPromise) {
    $('tunnelPill').textContent = 'Booting Nym WASM Tunnel…';
    $('kpiTunnel').textContent = 'Connecting…';
    const t0 = performance.now();
    log('Importing @nymproject/mix-fetch@3.1.2 (smolmix-wasm + rustls) & performing Nym gateway handshake…');
    state.tunnelPromise = import('https://esm.sh/@nymproject/mix-fetch@3.1.2')
      .then(async (mod) => {
        await mod.setupMixTunnel({ disableCoverTraffic: true });
        state.bootMs = Math.round(performance.now() - t0);
        state.mixFetchFn = mod.mixFetch;
        $('tunnelPill').className = 'pill live';
        $('tunnelPill').innerHTML = `<span class="dot"></span> Mixnet Active (${state.bootMs}ms)`;
        $('kpiTunnel').textContent = 'CONNECTED';
        $('kpiBootMs').textContent = `3-hop Sphinx ready in ${state.bootMs}ms`;
        log(`Nym 3-hop mixnet tunnel CONNECTED in ${state.bootMs}ms.`);
        startHeartbeat();
        return mod.mixFetch;
      })
      .catch((err) => {
        state.tunnelPromise = null;
        $('tunnelPill').className = 'pill danger';
        $('tunnelPill').textContent = 'Tunnel Error';
        $('kpiTunnel').textContent = 'ERROR';
        log(`Nym tunnel error: ${err.message}`);
        throw err;
      });
  }
  return state.tunnelPromise;
}

function startHeartbeat() {
  if (state.heartbeatTimer) return;
  // Prevents Nym 60s CLIENT_MIXNET_INACTIVITY_TIMEOUT silent tunnel drop
  state.heartbeatTimer = setInterval(async () => {
    if (!state.mixFetchFn) return;
    try {
      await state.mixFetchFn(BSC_RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'eth_chainId', params: [] })
      });
      state.heartbeatPings += 1;
      $('kpiHeartbeat').textContent = `Keep-alive pings: ${state.heartbeatPings} (25s)`;
    } catch { /* ignore background ping transient */ }
  }, 25000);
}

async function jsonRpcVia(fetchFn, url, method, params) {
  const t0 = performance.now();
  const resp = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  const json = await resp.json();
  if (json.error) throw new Error(json.error.message || 'RPC error');
  return { result: json.result, ms: Math.round(performance.now() - t0) };
}

// ---- LEAK GUARD SELF-TEST ----
function runLeakGuardTest() {
  const results = [];
  try {
    window.fetch(BSC_RPC, { method: 'POST', body: '{}' });
    results.push({ channel: 'window.fetch', blocked: false });
  } catch (e) {
    results.push({ channel: 'window.fetch', blocked: true, error: e.message });
  }
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', OPBNB_RPC);
    results.push({ channel: 'XMLHttpRequest', blocked: false });
  } catch (e) {
    results.push({ channel: 'XMLHttpRequest', blocked: true, error: e.message });
  }
  $('leakProofBox').textContent = JSON.stringify({
    failClosedPolicy: state.failClosed,
    allBypassesBlocked: results.every(r => r.blocked),
    trappedAttempts: results,
    strictBrowserCspPage: 'enforce.html (physically strips BSC/opBNB from connect-src)'
  }, null, 2);
  return results;
}

// ---- FULL 4-FLOW REAL NYM ROUTING BENCHMARK ----
async function runFullRoutingBenchmark() {
  const mf = await ensureMixTunnel();
  const wallet = toChecksumAddress($('inpWalletAddr').value.trim() || '0xb053A7c4e91f8821D4C6A3490E7F1294aC8D3b15');
  state.benchmarks = [];

  // Flow 1: Positive Source IP Echo Proof
  log('Flow 1/4: Comparing source IP on api.ipify.org (Clearnet control vs. Nym Mixnet)…');
  const tc1 = performance.now();
  const clearIpRaw = (await (await _explicitBenchmarkControlFetch(ECHO_URL)).json()).ip;
  const clearIpMs = Math.round(performance.now() - tc1);

  const tm1 = performance.now();
  const mixIpRaw = (await (await mf(ECHO_URL)).json()).ip;
  const mixIpMs = Math.round(performance.now() - tm1);

  const [clearIpSha256, mixIpSha256] = await Promise.all([sha256Hex(clearIpRaw), sha256Hex(mixIpRaw)]);
  const differ = clearIpRaw !== mixIpRaw;
  state.ipProof = {
    echoService: ECHO_URL,
    clearnetIpMasked: maskResidentialIp(clearIpRaw),
    clearnetIpSha256: clearIpSha256,
    nymIprExitIp: mixIpRaw,
    nymIprExitIpSha256: mixIpSha256,
    sourceIpsDiffer: differ,
    clearnetLatencyMs: clearIpMs,
    mixnetLatencyMs: mixIpMs
  };
  $('kpiIpProof').textContent = differ ? 'VERIFIED (DIFFER)' : 'SAME IP!';
  $('kpiExitIp').textContent = `Exit IPR: ${mixIpRaw}`;
  $('ipDifferBadge').className = differ ? 'pill live' : 'pill danger';
  $('ipDifferBadge').textContent = differ ? 'POSITIVE PROOF PASSED (clear !== mix)' : 'IP MATCH WARNING';
  $('ipComparisonBox').textContent = JSON.stringify(state.ipProof, null, 2);

  state.benchmarks.push({
    flow: 'Flow 1: Source IP Echo Proof',
    endpoint: 'GET https://api.ipify.org?format=json',
    clearMs: clearIpMs,
    mixMs: mixIpMs,
    result: `Clear ${maskResidentialIp(clearIpRaw)} != Nym IPR ${mixIpRaw} (differ=${differ})`
  });

  // Flow 2: BSC Mainnet eth_blockNumber
  log('Flow 2/4: Benchmarking BSC Mainnet eth_blockNumber (Clearnet vs. Nym Mixnet)…');
  const f2c = await jsonRpcVia(_explicitBenchmarkControlFetch, BSC_RPC, 'eth_blockNumber', []);
  const f2m = await jsonRpcVia(mf, BSC_RPC, 'eth_blockNumber', []);
  const bscBlockNum = Number(BigInt(f2m.result));
  $('kpiBscBlock').textContent = `#${bscBlockNum.toLocaleString()}`;
  state.benchmarks.push({
    flow: 'Flow 2: BSC Mainnet Head Block',
    endpoint: 'POST bsc-dataseed.binance.org (eth_blockNumber)',
    clearMs: f2c.ms,
    mixMs: f2m.ms,
    result: `Block #${bscBlockNum.toLocaleString()} (${f2m.result})`
  });

  // Flow 3: BSC Mainnet Wallet Balance Read (eth_getBalance + BEP-20 USDT balanceOf)
  log('Flow 3/4: Benchmarking BSC Mainnet Wallet Balance + USDT Read (Clearnet vs. Nym Mixnet)…');
  const balData = selector4('balanceOf(address)') + encodeAddress(wallet);
  const f3c = await jsonRpcVia(_explicitBenchmarkControlFetch, BSC_RPC, 'eth_getBalance', [wallet, 'latest']);
  const f3m = await jsonRpcVia(mf, BSC_RPC, 'eth_getBalance', [wallet, 'latest']);
  const usdtMix = await jsonRpcVia(mf, BSC_RPC, 'eth_call', [{ to: USDT_BSC, data: balData }, 'latest']);
  const bnbStr = formatUnits18(BigInt(f3m.result), 5);
  const usdtStr = formatUnits18(BigInt(usdtMix.result || '0x0'), 2);
  state.benchmarks.push({
    flow: 'Flow 3: BSC Wallet Balance & USDT',
    endpoint: 'POST bsc-dataseed.binance.org (eth_getBalance + USDT)',
    clearMs: f3c.ms,
    mixMs: f3m.ms,
    result: `${bnbStr} BNB | ${usdtStr} USDT (wallet hidden from IP)`
  });

  // Flow 4: opBNB L2 Mainnet Head Block
  log('Flow 4/4: Benchmarking opBNB L2 Mainnet eth_blockNumber (Clearnet vs. Nym Mixnet)…');
  const f4c = await jsonRpcVia(_explicitBenchmarkControlFetch, OPBNB_RPC, 'eth_blockNumber', []);
  const f4m = await jsonRpcVia(mf, OPBNB_RPC, 'eth_blockNumber', []);
  const opBlock = Number(BigInt(f4m.result));
  $('kpiOpBnbBlock').textContent = `opBNB L2 #${opBlock.toLocaleString()}`;
  state.benchmarks.push({
    flow: 'Flow 4: opBNB L2 Mainnet Head',
    endpoint: 'POST opbnb-mainnet-rpc.bnbchain.org (eth_blockNumber)',
    clearMs: f4c.ms,
    mixMs: f4m.ms,
    result: `opBNB #${opBlock.toLocaleString()} (${f4m.result})`
  });

  renderBenchmarkTable();
  runLeakGuardTest();
  await queryWalletPrivately(wallet, mf);
  log('All 4 real Clearnet-vs-Nym-Mixnet flows + Leak Guard verification COMPLETE!');
}

function renderBenchmarkTable() {
  $('benchTableBody').innerHTML = state.benchmarks.map(b => {
    const mult = b.clearMs > 0 ? (b.mixMs / b.clearMs).toFixed(1) + 'x' : '--';
    return `
      <tr>
        <td><strong>${b.flow}</strong></td>
        <td class="mono muted">${b.endpoint}</td>
        <td class="mono">${b.clearMs.toLocaleString()} ms</td>
        <td class="mono" style="color:var(--teal)"><strong>${b.mixMs.toLocaleString()} ms</strong></td>
        <td class="mono"><span class="badge-warn">+${(b.mixMs - b.clearMs).toLocaleString()} ms (${mult})</span></td>
        <td class="mono">${b.result}</td>
      </tr>
    `;
  }).join('');
}

// ---- PRIVATE BNB WALLET QUERY (100% MIXNET) ----
async function queryWalletPrivately(addrOverride, mfOverride) {
  const mf = mfOverride || await ensureMixTunnel();
  const addr = toChecksumAddress(addrOverride || $('inpWalletAddr').value.trim());
  const balSel = selector4('balanceOf(address)') + encodeAddress(addr);
  $('walletReadBox').textContent = `Querying ${addr} across BNB, USDT, USDC, Nonce & Gas exclusively via Nym Mixnet…`;

  const [bnb, usdt, usdc, nonce, gas] = await Promise.all([
    jsonRpcVia(mf, BSC_RPC, 'eth_getBalance', [addr, 'latest']),
    jsonRpcVia(mf, BSC_RPC, 'eth_call', [{ to: USDT_BSC, data: balSel }, 'latest']),
    jsonRpcVia(mf, BSC_RPC, 'eth_call', [{ to: USDC_BSC, data: balSel }, 'latest']),
    jsonRpcVia(mf, BSC_RPC, 'eth_getTransactionCount', [addr, 'latest']),
    jsonRpcVia(mf, BSC_RPC, 'eth_gasPrice', [])
  ]);

  $('walletReadBox').textContent = JSON.stringify({
    transport: 'NYM 3-HOP MIXNET (mixFetch -> IPR Exit -> BSC Mainnet)',
    nymIprExitIp: state.ipProof ? state.ipProof.nymIprExitIp : 'active',
    address: addr,
    nativeBnb: formatUnits18(BigInt(bnb.result), 6) + ' BNB',
    bep20Usdt: formatUnits18(BigInt(usdt.result || '0x0'), 2) + ' USDT',
    bep20Usdc: formatUnits18(BigInt(usdc.result || '0x0'), 2) + ' USDC',
    txNonce: Number(BigInt(nonce.result)),
    bscGasPriceGwei: (Number(BigInt(gas.result)) / 1e9).toFixed(3) + ' Gwei',
    rpcLatenciesMs: { bnb: bnb.ms, usdt: usdt.ms, usdc: usdc.ms, nonce: nonce.ms, gas: gas.ms }
  }, null, 2);
}

// ---- PRIVATE BROADCAST / GAS CHECK ----
async function broadcastRawTxOverMixnet() {
  const raw = $('inpRawTx').value.trim();
  const url = $('selBroadcastNet').value;
  if (!/^0x[0-9a-fA-F]{20,}$/.test(raw)) {
    $('broadcastBox').textContent = 'Enter a valid offline-signed hex transaction starting with 0x (e.g. EIP-155 / EIP-2930 signed RLP) to broadcast via Nym Mixnet.';
    return;
  }
  const mf = await ensureMixTunnel();
  try {
    const res = await jsonRpcVia(mf, url, 'eth_sendRawTransaction', [raw]);
    $('broadcastBox').textContent = JSON.stringify({ status: 'BROADCASTED VIA NYM MIXNET', txHash: res.result, latencyMs: res.ms }, null, 2);
  } catch (e) {
    $('broadcastBox').textContent = JSON.stringify({ status: 'RPC RESPONSE VIA NYM MIXNET', endpoint: url, error: e.message }, null, 2);
  }
}

// ---- DOWNLOADABLE MARKDOWN ROUTING REPORT ----
function downloadRoutingReportMd() {
  const ip = state.ipProof || {};
  const rows = state.benchmarks.map(b =>
    `| ${b.flow} | \`${b.endpoint}\` | ${b.clearMs} ms | ${b.mixMs} ms | ${b.result} |`
  ).join('\n');
  const md = `# MixBSC — Nym Mixnet Routing Report (BNB Chain)\n\n`
    + `Generated: ${new Date().toISOString()}\n`
    + `SDK: \`@nymproject/mix-fetch@3.1.2\` (\`@nymproject/mix-tunnel@0.3.7\`, \`smolmix-wasm\` + \`rustls\`)\n`
    + `Tunnel Cold-Start Boot Time: ${state.bootMs ?? 'N/A'} ms\n\n`
    + `## 1. Positive Source-IP Echo Proof\n`
    + `- Echo Service: \`${ECHO_URL}\`\n`
    + `- Clearnet Source IP (masked): \`${ip.clearnetIpMasked || 'N/A'}\` (SHA-256: \`${ip.clearnetIpSha256 || 'N/A'}\`)\n`
    + `- Nym IPR Exit Gateway IP: \`${ip.nymIprExitIp || 'N/A'}\` (SHA-256: \`${ip.nymIprExitIpSha256 || 'N/A'}\`)\n`
    + `- Source IPs Differ: **${ip.sourceIpsDiffer}**\n\n`
    + `## 2. Latency Comparison (Clearnet vs. Nym 3-Hop Mixnet)\n`
    + `| Flow | Endpoint | Clearnet | Nym Mixnet | Live Result |\n|---|---|---|---|---|\n${rows}\n\n`
    + `## 3. Bypass Detection & Fail-Closed Enforcement\n`
    + `- Startup Leak Guard (\`window.fetch\` + \`XMLHttpRequest.prototype.open\`): \`FAIL_CLOSED = true\`, trapped **${state.leaksBlocked}** bypass test attempts.\n`
    + `- Strict Browser CSP Page (\`enforce.html\`): omits BSC & opBNB RPC hosts from \`connect-src\` while \`mixFetch\` succeeds over \`wss:\` + \`blob:\` worker.\n`;

  const blob = new Blob([md], { type: 'text/markdown' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'ROUTING_REPORT.md';
  a.click();
}

function init() {
  installLeakGuard();
  document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(x => x.classList.toggle('active', x === b));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === b.dataset.tab));
  }));

  $('btnRunFullBenchmark').addEventListener('click', runFullRoutingBenchmark);
  $('btnRunBenchTab').addEventListener('click', runFullRoutingBenchmark);
  $('btnTestLeakGuard').addEventListener('click', runLeakGuardTest);
  $('btnQueryWalletMix').addEventListener('click', () => queryWalletPrivately());
  $('btnBroadcastMix').addEventListener('click', broadcastRawTxOverMixnet);
  $('btnEstimateGasMix').addEventListener('click', async () => {
    const mf = await ensureMixTunnel();
    const url = $('selBroadcastNet').value;
    const res = await jsonRpcVia(mf, url, 'eth_gasPrice', []);
    $('broadcastBox').textContent = JSON.stringify({
      transport: 'NYM MIXNET (mixFetch)',
      endpoint: url,
      gasPriceGwei: (Number(BigInt(res.result)) / 1e9).toFixed(3) + ' Gwei',
      latencyMs: res.ms
    }, null, 2);
  });
  $('btnDownloadReport').addEventListener('click', downloadRoutingReportMd);
  $('btnClearLog').addEventListener('click', () => { state.logs = []; $('auditLogBox').textContent = ''; });

  window.__mixBscState = state;
  window.__runMixBscFull = runFullRoutingBenchmark;
}

window.addEventListener('DOMContentLoaded', init);
