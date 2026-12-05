// Shared by the Trade and Portfolio pages: the market's addresses, the wallet
// (picker, account menu in the top bar, reconnect), toasts, sending a
// transaction, and reading a margin account. Each page sets window.CFG
// before loading this module, and loads @solana/web3.js as solanaWeb3.
const W = solanaWeb3;
export const { PublicKey, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction, SystemProgram, ComputeBudgetProgram } = W;
export const CFG = window.CFG;
export const conn = new W.Connection(CFG.rpc, "confirmed");
export const PROGRAM = new PublicKey(CFG.program), MARKET = new PublicKey(CFG.market), MARK = new PublicKey(CFG.mark);
export const MINT = new PublicKey(CFG.mint), POOL = new PublicKey(CFG.pool), FAUCET = new PublicKey(CFG.faucet), ADMIN = new PublicKey(CFG.admin);
export const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const UNIT = 0.001; // SOL per lot
// The devnet market's terms (setup.mjs): collateral per lot·cent, margins.
export const QUOTE = 10e-6; // USDC per lot·cent
export const IMR = 0.10, MMR = 0.05;

const enc = new TextEncoder();
export const bytes = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0); const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
export const u8 = (v) => Uint8Array.of(v);
export const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
export const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
export const ro = (pubkey) => ({ pubkey, isSigner: false, isWritable: false });
export const rw = (pubkey) => ({ pubkey, isSigner: false, isWritable: true });
export const sg = (pubkey, w = true) => ({ pubkey, isSigner: true, isWritable: w });
export const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data: bytes(...data) });
export const pda = (seeds, prog = PROGRAM) => PublicKey.findProgramAddressSync(seeds, prog)[0];
export const pageOf = (k) => pda([enc.encode("page"), MARKET.toBytes(), u64(k)]);
export const pageIdx = (price) => { const k = Math.floor(price / CFG.top); return [k - 1, k, k + 1].filter((x) => x >= 0); };
export const tail = (price) => [...pageIdx(price).map(pageOf).map(rw), ro(MARK)];
export const marginOf = (owner) => pda([enc.encode("margin"), owner.toBytes(), MINT.toBytes()]);
export const $ = (id) => document.getElementById(id);
export const usd = (cents) => (cents / 100).toFixed(2);
export const money = (x) => (x < 0 ? "−" : "") + "$" + Math.abs(x).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---- Toasts ----------------------------------------------------------------
document.body.insertAdjacentHTML("beforeend", `<div id="toasts"></div>`);
export function toast(msg, kind = "", link) {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.textContent = msg;
  if (link) t.append(" ", Object.assign(document.createElement("a"), { href: link.href, target: "_blank", rel: "noopener", textContent: link.text }));
  $("toasts").append(t);
  setTimeout(() => t.remove(), kind === "err" ? 7000 : 5000);
}

// Wallet and program errors, in words.
export function niceError(err) {
  const m = String(err?.message ?? err);
  if (/reject|denied|cancel/i.test(m)) return "Request cancelled in the wallet.";
  if (/custom program error: 0x5\b|"Custom":5\b/.test(m)) return "That price crosses the book: use a market order, or a price on your side of the spread.";
  if (/custom program error: 0x68|"Custom":104/.test(m)) return "Not enough margin for this order.";
  if (/insufficient|0x1\b/i.test(m)) return "Not enough devnet SOL for fees: get some at faucet.solana.com.";
  if (/blockhash|not confirmed|timeout/i.test(m)) return "The network was slow: please try again.";
  return m.length > 160 ? m.slice(0, 160) + "…" : m;
}
export function guard(f) {
  return async (e) => {
    const b = e?.currentTarget;
    if (b) b.disabled = true;
    try { await f(); } catch (err) { console.error(err); toast(niceError(err), "err"); }
    finally { if (b) b.disabled = false; }
  };
}

// ---- Wallets ---------------------------------------------------------------
// Found two ways: the Wallet Standard (wallets register themselves with the
// page) and the objects the common wallets inject.
export const acct = { wallet: null, owner: null, margin: null };
const listeners = [];
export const onAccount = (f) => listeners.push(f);
const changed = () => listeners.forEach((f) => f(acct));

const KNOWN = [
  { name: "Phantom", url: "https://phantom.com/download", injected: () => window.phantom?.solana },
  { name: "Solflare", url: "https://solflare.com/download", injected: () => window.solflare },
  { name: "Backpack", url: "https://backpack.app/download", injected: () => window.backpack },
];
const standard = new Map();
// Not offered: MetaMask has no Solana devnet outside its desktop extension,
// and warns against the site on connect.
const HIDDEN = /metamask/i;
const api = { register: (...ws) => { for (const w of ws) if (w?.features?.["standard:connect"] && w?.features?.["solana:signTransaction"] && !HIDDEN.test(w.name)) standard.set(w.name, w); renderWallets(); return () => {}; } };
window.addEventListener("wallet-standard:register-wallet", (e) => { try { e.detail(api); } catch {} });
window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));

function fromInjected(p, name, icon) {
  return {
    name, icon,
    async connect(opts) { const r = await p.connect(opts); this.publicKey = new PublicKey((r?.publicKey ?? p.publicKey).toString()); },
    signTransaction: (tx) => p.signTransaction(tx),
    async disconnect() { try { await p.disconnect?.(); } catch {} },
  };
}
const DEVNET = ["solana:devnet", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"];
function fromStandard(w) {
  return {
    name: w.name, icon: w.icon,
    async connect() {
      const { accounts } = await w.features["standard:connect"].connect();
      this.pick(accounts);
      // The wallet reports when its account or network changes.
      w.features["standard:events"]?.on("change", (e) => { if (e.accounts) { this.pick(e.accounts); showNetwork(); } });
    },
    // Prefer an account on devnet; remember whether there is one. Wallets
    // name devnet either way: the alias, or its genesis-hash form.
    pick(accounts) {
      const dev = (x) => x.chains?.find((c) => DEVNET.includes(c));
      const a = accounts.find(dev) ?? accounts[0];
      this.account = a;
      this.chain = dev(a) ?? "solana:devnet";
      this.publicKey = new PublicKey(a.address);
      this.devnet = a.chains?.length ? !!dev(a) : null;
    },
    async signTransaction(tx) {
      const [r] = await w.features["solana:signTransaction"].signTransaction({ transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }), account: this.account, chain: this.chain });
      return Transaction.from(r.signedTransaction);
    },
    async disconnect() { try { await w.features["standard:disconnect"]?.disconnect(); } catch {} },
  };
}
// Installed wallets first, then the common ones to install.
function walletOptions() {
  const out = [], seen = new Set();
  for (const k of KNOWN) {
    const inj = k.injected(), std = standard.get(k.name);
    if (inj || std) out.push({ name: k.name, icon: std?.icon, make: () => (inj ? fromInjected(inj, k.name, std?.icon) : fromStandard(std)) });
    seen.add(k.name);
  }
  for (const [name, w] of standard) if (!seen.has(name)) { out.push({ name, icon: w.icon, make: () => fromStandard(w) }); seen.add(name); }
  if (!out.length && window.solana?.signTransaction) out.push({ name: "Browser wallet", make: () => fromInjected(window.solana, "Browser wallet") });
  for (const k of KNOWN) if (!out.some((o) => o.name === k.name)) out.push({ name: k.name, url: k.url });
  return out;
}

// The picker and the account menu, in every page's top bar.
document.body.insertAdjacentHTML("beforeend", `<div class="modal-bg" id="walletModal">
  <div class="modal" role="dialog" aria-labelledby="wmTitle">
    <button class="modal-x" id="wmClose" aria-label="Close">×</button>
    <h3 id="wmTitle">Connect a wallet</h3>
    <p class="sub">AxioPerp runs on Solana devnet with test funds.</p>
    <div id="walletList"></div>
    <div class="foot">Set your wallet's network to Devnet before trading.</div>
  </div>
</div>`);
function renderWallets() {
  const list = $("walletList");
  if (!list) return;
  list.innerHTML = "";
  for (const o of walletOptions()) {
    const el = document.createElement(o.url ? "a" : "button");
    el.className = "wallet-opt" + (o.url ? "" : " ready");
    if (o.url) { el.href = o.url; el.target = "_blank"; el.rel = "noopener"; }
    // Built with DOM calls: names and icons come from the wallets themselves.
    const icon = o.icon ? Object.assign(document.createElement("img"), { src: o.icon, alt: "" }) : Object.assign(document.createElement("span"), { className: "av", textContent: o.name[0] });
    const name = Object.assign(document.createElement("span"), { textContent: o.name });
    const tag = Object.assign(document.createElement("span"), { className: `tag ${o.url ? "get" : "ok"}`, textContent: o.url ? "Install ↗" : "Detected" });
    el.append(icon, name, tag);
    if (!o.url) el.onclick = guard(() => useWallet(o));
    list.append(el);
  }
}
async function useWallet(o, silent = false) {
  const w = o.make();
  await w.connect(silent ? { onlyIfTrusted: true } : undefined);
  acct.wallet = w;
  acct.owner = w.publicKey;
  acct.margin = marginOf(acct.owner);
  try { localStorage.setItem("axp.wallet", o.name); } catch {}
  $("walletModal").classList.remove("open");
  const a = acct.owner.toBase58();
  $("connect").innerHTML = `<span class="chip"><span class="dot"></span><span class="mono">${a.slice(0, 4)}…${a.slice(-4)}</span><span style="opacity:.6">▾</span></span>`;
  $("connect").classList.add("ghost");
  showNetwork();
  if (!silent) toast(`Connected ${w.name}`, "ok");
  changed();
}
function showNetwork() {
  const w = acct.wallet;
  if (!w) { $("who").textContent = ""; return; }
  if (w.devnet === false) {
    $("who").textContent = `${w.name} · `;
    $("who").append(Object.assign(document.createElement("span"), { className: "ask", textContent: "not on devnet" }));
    toast(`${w.name} is not on Solana Devnet. Switch its network to Devnet, then trade. In Phantom: Settings → Developer settings → Testnet mode.`, "err");
  } else {
    $("who").textContent = `${w.name} · devnet`;
  }
}
export function openWallets() {
  if (acct.wallet) { $("acctMenu").classList.toggle("open"); return; }
  renderWallets();
  $("walletModal").classList.add("open");
}
async function disconnect() {
  await acct.wallet?.disconnect();
  acct.wallet = acct.owner = acct.margin = null;
  try { localStorage.removeItem("axp.wallet"); } catch {}
  $("acctMenu").classList.remove("open");
  $("connect").textContent = "Connect wallet";
  $("connect").classList.remove("ghost");
  showNetwork();
  changed();
}
$("connect").onclick = guard(async () => openWallets());
$("wmClose").onclick = () => $("walletModal").classList.remove("open");
$("walletModal").onclick = (e) => { if (e.target.id === "walletModal") e.target.classList.remove("open"); };
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("walletModal").classList.remove("open"); });
document.addEventListener("click", (e) => { if (!e.target.closest(".acct")) $("acctMenu").classList.remove("open"); });
$("copyAddr").onclick = async () => { await navigator.clipboard?.writeText(acct.owner.toBase58()); $("acctMenu").classList.remove("open"); toast("Address copied", "ok"); };
$("viewAddr").onclick = () => { window.open(`https://explorer.solana.com/address/${acct.owner.toBase58()}?cluster=devnet`, "_blank", "noopener"); $("acctMenu").classList.remove("open"); };
$("disconnect").onclick = guard(disconnect);
// Reconnect silently to the wallet used last time, if it still trusts the site.
window.addEventListener("load", () => {
  let last = null;
  try { last = localStorage.getItem("axp.wallet"); } catch {}
  const o = last && walletOptions().find((x) => x.name === last && x.make);
  if (o) useWallet(o, true).catch(() => {});
});

// ---- Sending ---------------------------------------------------------------
// Signs with the connected wallet, sends to devnet, waits for confirmation,
// and reports the compute units in a toast linking to the explorer.
export async function sendTx(label, ixs) {
  const { wallet, owner } = acct;
  if (!wallet) throw new Error("Connect a wallet first.");
  // Catch the two common setup problems before the wallet does: it would
  // simulate against the wrong network and show only "reverted".
  if (wallet.devnet === false) throw new Error(`${wallet.name} is on Solana Mainnet. Switch it to Devnet, then try again.`);
  if ((await conn.getBalance(owner)) < 10_000) throw new Error("This wallet has no devnet SOL for fees: get some free at faucet.solana.com, then try again.");
  const units = 300_000 + Math.floor(Math.random() * 1000);
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs);
  tx.feePayer = owner;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  const signed = await wallet.signTransaction(tx);
  const sig = await conn.sendRawTransaction(signed.serialize());
  await conn.confirmTransaction(sig, "confirmed");
  const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const err = t?.meta?.err, cu = t?.meta?.computeUnitsConsumed;
  const link = { href: `https://explorer.solana.com/tx/${sig}?cluster=devnet`, text: `${cu?.toLocaleString() ?? "–"} CU ↗` };
  window.dispatchEvent(new CustomEvent("axp:tx", { detail: { label, sig, cu, err } }));
  if (err) throw new Error(JSON.stringify(err));
  toast(`${label} ·`, "ok", link);
  changed();
  return { sig, cu };
}

// ---- Margin account --------------------------------------------------------
// Layout (programs/perp/src/state.rs): collateral i128 at 80, reserved u128
// at 96; positions from 112, 124 bytes each (market, size i64, entry u128 =
// cost in lot·cents); orders from 1104, 80 bytes each (market, price,
// clock, seq, side, used, _, size, reserved).
export function parseMargin(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const i128 = (o) => (v.getBigInt64(o + 8, true) << 64n) + v.getBigUint64(o, true);
  const u128 = (o) => (v.getBigUint64(o + 8, true) << 64n) + v.getBigUint64(o, true);
  const positions = [];
  for (let i = 0; i < 8; i++) {
    const o = 112 + i * 124;
    const size = Number(v.getBigInt64(o + 32, true));
    if (size && new PublicKey(d.slice(o, o + 32)).equals(MARKET)) positions.push({ size, entry: Number(u128(o + 40)) });
  }
  const orders = [];
  for (let slot = 0; slot < 32; slot++) {
    const o = 1104 + slot * 80;
    if (!d[o + 53]) continue;
    orders.push({ slot, price: Number(v.getBigUint64(o + 32, true)), clock: v.getBigUint64(o + 40, true), seq: v.getUint32(o + 48, true), side: d[o + 52], size: Number(v.getBigUint64(o + 56, true)) });
  }
  return { collateral: Number(i128(80)) / 1e6, reserved: Number(u128(96)) / 1e6, positions, orders };
}

// Entry price, unrealized P&L and an estimated liquidation price for a
// position, at a mark in cents. Funding and deleveraging not yet settled
// into the account are not included, hence "≈" on the page.
export function positionView(p, markCents, collateral) {
  const n = Math.abs(p.size), long = p.size > 0;
  const entryCents = p.entry / n;
  const upnl = (long ? n * markCents - p.entry : p.entry - n * markCents) * QUOTE;
  // Equity equals maintenance margin: C + q(±(nP − E)) = MMR·q·n·P.
  const q = QUOTE;
  const liq = long ? (q * p.entry - collateral) / (q * n * (1 - MMR)) : (collateral + q * p.entry) / (q * n * (1 + MMR));
  // A liquidation price below zero or beyond ten times the mark means the
  // collateral covers the position for any move that matters: none.
  return { n, long, entryCents, upnl, liqCents: liq > 0 && liq < 10 * markCents ? liq : null, notional: n * markCents * q };
}

export async function readMark() {
  const m = (await conn.getAccountInfo(MARK)).data;
  return Number(new DataView(m.buffer, m.byteOffset, m.byteLength).getBigUint64(72, true)) / 1e6;
}

// The account as it really stands. Fills are booked lazily: the book knows
// an order was hit, the margin account learns it at the next claim. So the
// claim is simulated (nothing signed or sent) and the account read as it
// would be after it. Returns the live account, the mark, and per open order
// the lots filled but not yet claimed (`unclaimed`).
export async function readLive() {
  const a = await conn.getAccountInfo(acct.margin);
  if (!a) return null;
  const raw = parseMargin(a.data);
  if (!raw.orders.length) return { ...raw, mark: await readMark(), unclaimed: 0 };
  const msg = new TransactionMessage({ payerKey: acct.owner, recentBlockhash: PublicKey.default.toBase58(), instructions: [claimIx(raw.orders)] }).compileToV0Message();
  const r = await conn.simulateTransaction(new VersionedTransaction(msg), {
    sigVerify: false, replaceRecentBlockhash: true,
    accounts: { encoding: "base64", addresses: [acct.margin.toBase58(), MARK.toBase58()] },
  });
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const mk = r.value.accounts?.[1] && b64(r.value.accounts[1].data[0]);
  const mark = mk ? Number(new DataView(mk.buffer).getBigUint64(72, true)) / 1e6 : await readMark();
  if (r.value.err) console.warn("live read:", JSON.stringify(r.value.err), (r.value.logs ?? []).slice(-3).join(" | "));
  // Nothing filled anywhere: the claim fails with "still live" and the
  // stored account is already exact.
  if (r.value.err || !r.value.accounts?.[0]) return { ...raw, orders: raw.orders.map((o) => ({ ...o, filled: 0 })), mark, unclaimed: 0 };
  const live = parseMargin(b64(r.value.accounts[0].data[0]));
  const left = new Map(live.orders.map((o) => [o.slot, o.size]));
  const orders = raw.orders.map((o) => ({ ...o, filled: o.size - (left.get(o.slot) ?? 0), size: left.get(o.slot) ?? 0 }));
  return { ...live, orders, mark, unclaimed: orders.reduce((s, o) => s + o.filled, 0) };
}

// Closing a position: an opposite market order for its whole live size.
// Unclaimed fills are claimed first in the same transaction, so the stored
// position equals the live one when the order is booked.
export const takeIx = (side, lots, nearCents) => ix([sg(acct.owner, false), rw(acct.margin), rw(MARKET), ...tail(nearCents)], [u8(8), u8(side), u64(lots), u64(0)]);
export async function closePosition() {
  const live = await readLive();
  const p = live?.positions[0];
  if (!p) { toast("No position to close."); return; }
  const filled = live.orders.filter((o) => o.filled);
  const ixs = [...(filled.length ? [claimIx(filled)] : []), takeIx(p.size > 0 ? 1 : 0, Math.abs(p.size), live.mark)];
  return sendTx(`Closed ${p.size > 0 ? "+" : "−"}${(Math.abs(p.size) * UNIT).toFixed(3)} SOL`, ixs);
}

// Order instructions shared by both pages.
export const cancelIx = (o) => ix([sg(acct.owner, false), rw(acct.margin), rw(MARKET), ...tail(o.price)], [u8(7), u64(o.price), u64(o.clock), u32(Number(o.seq))]);
export const claimIx = (orders) => ix([sg(acct.owner, false), rw(acct.margin), rw(MARKET), rw(acct.margin), ...tail(orders[orders.length - 1].price)],
  [u8(9), u8(orders.length), ...orders.flatMap((o) => [u64(o.price), u64(o.clock), u32(Number(o.seq))])]);
