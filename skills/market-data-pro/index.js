/**
 * ExoClaw Market Data Pro — 14+ live data sources for market intelligence.
 * Crypto, prediction markets, DeFi, news, sentiment, on-chain data.
 *
 * OpenFang skill: exports activate(ctx) and tool handlers.
 */

const https = require('https');
const http = require('http');

// ── HTTP helpers ──
function httpsGet(url, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout, headers: { 'User-Agent': 'ExoClaw/1.0' } }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString();
        try { resolve(JSON.parse(body)); } catch { resolve(body); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

// CoinGecko rate limit cache
let cgCache = {};
const CG_CACHE_TTL = 90000; // 90s
function cachedCoinGeckoGet(url) {
  if (cgCache[url] && Date.now() - cgCache[url].ts < CG_CACHE_TTL) return Promise.resolve(cgCache[url].data);
  return httpsGet(url).then(data => { cgCache[url] = { data, ts: Date.now() }; return data; });
}

// ── Data Fetchers ──

async function fetchCrypto() {
  try {
    const data = await cachedCoinGeckoGet('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=20&sparkline=false&price_change_percentage=1h%2C24h%2C7d');
    const lines = ['=== CRYPTO MARKET ===', `Fetched: ${new Date().toISOString()}`, ''];
    for (const c of (data || [])) {
      const p1h = c.price_change_percentage_1h_in_currency?.toFixed(1) || '?';
      const p24h = c.price_change_percentage_24h?.toFixed(1) || '?';
      const p7d = c.price_change_percentage_7d_in_currency?.toFixed(1) || '?';
      const mcap = (c.market_cap / 1e9).toFixed(1);
      lines.push(`${c.symbol.toUpperCase()}: $${c.current_price?.toLocaleString()} | 1h: ${p1h}% | 24h: ${p24h}% | 7d: ${p7d}% | MCap: $${mcap}B`);
    }
    return lines.join('\n');
  } catch (e) { return '[Crypto data unavailable: ' + e.message + ']'; }
}

async function fetchCryptoTrending() {
  try {
    const data = await cachedCoinGeckoGet('https://api.coingecko.com/api/v3/search/trending');
    const coins = data?.coins || [];
    const lines = ['=== COINGECKO — TRENDING ===', ''];
    for (const c of coins.slice(0, 10)) {
      const item = c.item;
      lines.push(`• ${item.name} (${item.symbol}) — Rank #${item.market_cap_rank || '?'} | Price BTC: ${item.price_btc?.toFixed(8) || '?'}`);
    }
    return lines.join('\n');
  } catch (e) { return '[CoinGecko trending unavailable: ' + e.message + ']'; }
}

async function fetchCryptoGainers() {
  try {
    const data = await cachedCoinGeckoGet('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=percent_change_24h_desc&per_page=15&page=1&sparkline=false');
    const lines = ['=== COINGECKO — TOP GAINERS (24h) ===', ''];
    for (const c of data || []) {
      lines.push(`${c.symbol.toUpperCase()}: $${c.current_price} (+${c.price_change_percentage_24h?.toFixed(1)}%) MCap: $${(c.market_cap / 1e6).toFixed(0)}M`);
    }
    return lines.join('\n');
  } catch (e) { return '[CoinGecko gainers unavailable: ' + e.message + ']'; }
}

async function fetchBinance() {
  try {
    const data = await httpsGet('https://api.binance.com/api/v3/ticker/24hr');
    const usdt = data.filter(t => t.symbol.endsWith('USDT')).sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume)).slice(0, 20);
    const lines = ['=== BINANCE — TOP 20 USDT PAIRS (24h) ===', ''];
    for (const t of usdt) {
      const sym = t.symbol.replace('USDT', '');
      const price = parseFloat(t.lastPrice).toLocaleString(undefined, { maximumFractionDigits: 6 });
      const chg = parseFloat(t.priceChangePercent).toFixed(2);
      const vol = (parseFloat(t.quoteVolume) / 1e6).toFixed(1);
      lines.push(`${sym}: $${price} (${chg > 0 ? '+' : ''}${chg}%) Vol: $${vol}M`);
    }
    return lines.join('\n');
  } catch (e) { return '[Binance tickers unavailable: ' + e.message + ']'; }
}

async function fetchBinanceFunding() {
  try {
    const data = await httpsGet('https://fapi.binance.com/fapi/v1/premiumIndex');
    const sorted = data.sort((a, b) => Math.abs(parseFloat(b.lastFundingRate)) - Math.abs(parseFloat(a.lastFundingRate))).slice(0, 15);
    const lines = ['=== BINANCE FUTURES — FUNDING RATES ===', ''];
    for (const f of sorted) {
      const rate = (parseFloat(f.lastFundingRate) * 100).toFixed(4);
      const price = parseFloat(f.markPrice).toLocaleString(undefined, { maximumFractionDigits: 2 });
      lines.push(`${f.symbol}: ${rate}% | Mark: $${price}`);
    }
    return lines.join('\n');
  } catch (e) { return '[Binance funding unavailable: ' + e.message + ']'; }
}

async function fetchBinanceOI() {
  try {
    const data = await httpsGet('https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT');
    const btcOI = data?.openInterest ? parseFloat(data.openInterest) : 0;
    const ethData = await httpsGet('https://fapi.binance.com/fapi/v1/openInterest?symbol=ETHUSDT').catch(() => null);
    const ethOI = ethData?.openInterest ? parseFloat(ethData.openInterest) : 0;
    const lines = ['=== BINANCE FUTURES — OPEN INTEREST ===', ''];
    lines.push(`BTC/USDT OI: ${btcOI.toLocaleString()} BTC`);
    if (ethOI) lines.push(`ETH/USDT OI: ${ethOI.toLocaleString()} ETH`);
    return lines.join('\n');
  } catch (e) { return '[Binance OI unavailable: ' + e.message + ']'; }
}

async function fetchBinanceLongShort() {
  try {
    const data = await httpsGet('https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=5');
    const lines = ['=== BTC LONG/SHORT RATIO (1h) ===', ''];
    for (const d of (data || [])) {
      const ratio = parseFloat(d.longShortRatio).toFixed(3);
      const longPct = (parseFloat(d.longAccount) * 100).toFixed(1);
      const shortPct = (parseFloat(d.shortAccount) * 100).toFixed(1);
      lines.push(`${new Date(d.timestamp).toISOString().slice(11, 16)} — L/S: ${ratio} | Long: ${longPct}% | Short: ${shortPct}%`);
    }
    return lines.join('\n');
  } catch (e) { return '[Long/Short ratio unavailable: ' + e.message + ']'; }
}

async function fetchDexScreener() {
  try {
    const data = await httpsGet('https://api.dexscreener.com/latest/dex/tokens/SOL,ETH,BTC');
    const pairs = (data?.pairs || []).sort((a, b) => (b.volume?.h24 || 0) - (a.volume?.h24 || 0)).slice(0, 15);
    const lines = ['=== DEX SCREENER — TOP PAIRS BY VOLUME ===', ''];
    for (const p of pairs) {
      const name = `${p.baseToken?.symbol}/${p.quoteToken?.symbol}`;
      const price = p.priceUsd ? `$${parseFloat(p.priceUsd).toLocaleString(undefined, { maximumFractionDigits: 6 })}` : '?';
      const vol = p.volume?.h24 ? `$${(p.volume.h24 / 1e3).toFixed(0)}K` : '?';
      const chg = p.priceChange?.h24 ? `${p.priceChange.h24 > 0 ? '+' : ''}${p.priceChange.h24.toFixed(1)}%` : '';
      lines.push(`${name} (${p.dexId || '?'}): ${price} | 24h Vol: ${vol} | ${chg}`);
    }
    return lines.join('\n');
  } catch (e) { return '[DEX Screener unavailable: ' + e.message + ']'; }
}

async function fetchPolymarket() {
  try {
    const data = await httpsGet('https://gamma-api.polymarket.com/markets?limit=15&active=true&closed=false&order=volume24hr&ascending=false');
    const lines = ['=== POLYMARKET — TOP BY VOLUME ===', `Fetched: ${new Date().toISOString()}`, ''];
    for (const m of (data || [])) {
      const q = m.question || m.title;
      if (!q) continue;
      const outcomes = m.outcomePrices ? JSON.parse(m.outcomePrices) : [];
      const yesPrice = outcomes[0] ? `${(parseFloat(outcomes[0]) * 100).toFixed(0)}%` : '?';
      const vol = m.volume24hr ? `$${(parseFloat(m.volume24hr) / 1e3).toFixed(0)}K` : '?';
      const liq = m.liquidityClob ? `$${(parseFloat(m.liquidityClob) / 1e3).toFixed(0)}K` : '?';
      lines.push(`• ${q}`);
      lines.push(`  YES: ${yesPrice} | 24h Vol: ${vol} | Liquidity: ${liq}`);
      lines.push('');
    }
    return lines.join('\n');
  } catch (e) { return '[Polymarket unavailable: ' + e.message + ']'; }
}

async function fetchKalshi() {
  try {
    const data = await httpsGet('https://api.elections.kalshi.com/trade-api/v2/markets?limit=15&status=open');
    const markets = data?.markets || [];
    const lines = ['=== KALSHI — TOP MARKETS ===', `Fetched: ${new Date().toISOString()}`, ''];
    for (const m of markets) {
      const yes = m.yes_ask != null ? `${m.yes_ask}¢` : '?';
      const vol = m.volume || 0;
      lines.push(`• ${m.title || m.ticker}`);
      lines.push(`  YES: ${yes} | Volume: ${vol}`);
      lines.push('');
    }
    return lines.join('\n');
  } catch (e) { return '[Kalshi unavailable: ' + e.message + ']'; }
}

async function fetchManifold() {
  try {
    const markets = await httpsGet('https://api.manifold.markets/v0/search-markets?sort=liquidity&limit=12&filter=open');
    if (!Array.isArray(markets)) return '[Manifold unavailable]';
    const lines = ['=== MANIFOLD MARKETS — TOP BY LIQUIDITY ===', ''];
    for (const m of markets) {
      const prob = m.probability != null ? `${(m.probability * 100).toFixed(1)}%` : '-';
      lines.push(`• ${m.question}`);
      lines.push(`  Prob: ${prob} | Vol: $${Math.round(m.volume || 0)} | Liquidity: $${Math.round(m.totalLiquidity || 0)}`);
    }
    return lines.join('\n');
  } catch (e) { return '[Manifold unavailable: ' + e.message + ']'; }
}

async function fetchMetaculus() {
  try {
    const data = await httpsGet('https://www.metaculus.com/api2/questions/?order_by=-activity&limit=10&status=open&type=forecast');
    const results = data?.results || [];
    const lines = ['=== METACULUS — TOP ACTIVE QUESTIONS ===', ''];
    for (const q of results) {
      const median = q.community_prediction?.full?.q2;
      const pred = median != null ? `${(median * 100).toFixed(0)}%` : '-';
      lines.push(`• ${q.title}`);
      lines.push(`  Community: ${pred} | Forecasters: ${q.number_of_forecasters || 0}`);
    }
    return lines.join('\n');
  } catch (e) { return '[Metaculus unavailable: ' + e.message + ']'; }
}

async function fetchDefi() {
  try {
    const data = await httpsGet('https://api.llama.fi/protocols');
    const top = (data || []).sort((a, b) => (b.tvl || 0) - (a.tvl || 0)).slice(0, 20);
    const lines = ['=== DEFI LLAMA — TOP PROTOCOLS BY TVL ===', ''];
    for (const p of top) {
      const tvl = (p.tvl / 1e9).toFixed(2);
      const change = p.change_1d ? `${p.change_1d > 0 ? '+' : ''}${p.change_1d.toFixed(1)}%` : '';
      lines.push(`${p.name} (${p.chain || p.chains?.join(',')}): $${tvl}B TVL ${change}`);
    }
    return lines.join('\n');
  } catch (e) { return '[DeFi Llama unavailable: ' + e.message + ']'; }
}

async function fetchDefiYields() {
  try {
    const data = await httpsGet('https://yields.llama.fi/pools');
    const pools = (data?.data || [])
      .filter(p => p.tvlUsd > 1000000 && p.apy > 0)
      .sort((a, b) => b.apy - a.apy)
      .slice(0, 20);
    const lines = ['=== DEFI YIELDS — TOP APY POOLS (>$1M TVL) ===', ''];
    for (const p of pools) {
      lines.push(`${p.symbol} (${p.project}, ${p.chain}): APY ${p.apy.toFixed(1)}% | TVL: $${(p.tvlUsd / 1e6).toFixed(1)}M`);
    }
    return lines.join('\n');
  } catch (e) { return '[DeFi yields unavailable: ' + e.message + ']'; }
}

async function fetchDefiStablecoins() {
  try {
    const data = await httpsGet('https://stablecoins.llama.fi/stablecoins?includePrices=true');
    const stables = (data?.peggedAssets || []).sort((a, b) => (b.circulating?.peggedUSD || 0) - (a.circulating?.peggedUSD || 0)).slice(0, 10);
    const lines = ['=== STABLECOINS — MARKET OVERVIEW ===', ''];
    for (const s of stables) {
      const mcap = ((s.circulating?.peggedUSD || 0) / 1e9).toFixed(2);
      const price = s.price != null ? `$${s.price.toFixed(4)}` : '$?';
      lines.push(`${s.name} (${s.symbol}): ${price} | MCap: $${mcap}B`);
    }
    return lines.join('\n');
  } catch (e) { return '[Stablecoins unavailable: ' + e.message + ']'; }
}

async function fetchLiquidations() {
  try {
    const data = await httpsGet('https://open-api.coinglass.com/public/v2/liquidation_history?time_type=all&symbol=BTC');
    const lines = ['=== CRYPTO LIQUIDATIONS ===', ''];
    if (data?.data) {
      for (const entry of (data.data || []).slice(0, 5)) {
        const long = ((entry.longVolUsd || 0) / 1e6).toFixed(1);
        const short = ((entry.shortVolUsd || 0) / 1e6).toFixed(1);
        lines.push(`${entry.createTime || '?'}: Longs $${long}M | Shorts $${short}M`);
      }
    }
    return lines.join('\n');
  } catch (e) { return '[Liquidations unavailable: ' + e.message + ']'; }
}

async function fetchFearGreed() {
  try {
    const data = await httpsGet('https://api.alternative.me/fng/?limit=5');
    const entries = data?.data || [];
    const lines = ['=== CRYPTO FEAR & GREED INDEX ===', ''];
    for (const e of entries) {
      lines.push(`${new Date(e.timestamp * 1000).toISOString().slice(0, 10)}: ${e.value} — ${e.value_classification}`);
    }
    return lines.join('\n');
  } catch (e) { return '[Fear & Greed unavailable: ' + e.message + ']'; }
}

async function fetchReddit({ subreddit } = {}) {
  const sub = subreddit || 'cryptocurrency';
  try {
    const data = await httpsGet(`https://www.reddit.com/r/${sub}/hot.json?limit=15`);
    const posts = data?.data?.children || [];
    const lines = [`=== REDDIT r/${sub} ===`, ''];
    for (const p of posts) {
      const d = p.data;
      if (d.stickied) continue;
      lines.push(`• [${d.score}↑] ${d.title} (${d.num_comments} comments)`);
    }
    return lines.join('\n');
  } catch (e) { return `[Reddit r/${sub} unavailable: ${e.message}]`; }
}

async function fetchHackernews() {
  try {
    const ids = await httpsGet('https://hacker-news.firebaseio.com/v0/topstories.json');
    if (!Array.isArray(ids)) return '[HackerNews unavailable]';
    const stories = await Promise.all(ids.slice(0, 10).map(id => httpsGet(`https://hacker-news.firebaseio.com/v0/item/${id}.json`)));
    const lines = ['=== HACKER NEWS — TOP STORIES ===', ''];
    for (const s of stories) {
      if (!s) continue;
      lines.push(`• [${s.score}↑] ${s.title} (${s.descendants || 0} comments)`);
    }
    return lines.join('\n');
  } catch (e) { return '[HackerNews unavailable: ' + e.message + ']'; }
}

async function fetchNews({ query } = {}) {
  const q = query || 'crypto';
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
    const xml = await httpsGet(url);
    if (typeof xml !== 'string') return '[Google News unavailable]';
    const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
    const lines = [`=== NEWS: "${q}" ===`, ''];
    for (const item of items.slice(0, 10)) {
      const title = (item.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
      const clean = title.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
      if (clean) lines.push(`• ${clean}`);
    }
    return lines.join('\n');
  } catch (e) { return '[News unavailable: ' + e.message + ']'; }
}

async function fetchStocks() {
  const symbols = ['SPY', 'QQQ', 'DIA', 'IWM', '^VIX'];
  const lines = ['=== STOCK MARKET ===', ''];
  for (const sym of symbols) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5d`;
      const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(5000) });
      if (!resp.ok) continue;
      const data = await resp.json();
      const meta = data?.chart?.result?.[0]?.meta;
      if (!meta) continue;
      const price = meta.regularMarketPrice;
      const prevClose = meta.chartPreviousClose;
      const change = prevClose ? ((price - prevClose) / prevClose * 100).toFixed(2) : '?';
      lines.push(`${sym}: $${price?.toFixed(2)} (${change > 0 ? '+' : ''}${change}%)`);
    } catch {}
  }
  return lines.join('\n');
}

async function fetchTreasury() {
  try {
    const data = await httpsGet('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=20');
    const records = data?.data || [];
    const lines = ['=== US TREASURY RATES ===', ''];
    const seen = new Set();
    for (const r of records) {
      if (seen.has(r.security_desc)) continue;
      seen.add(r.security_desc);
      lines.push(`• ${r.security_desc}: ${r.avg_interest_rate_amt}% (${r.record_date})`);
    }
    return lines.join('\n');
  } catch (e) { return '[Treasury data unavailable: ' + e.message + ']'; }
}

async function fetchWhaleAlerts() {
  try {
    const data = await httpsGet('https://blockchain.info/unconfirmed-transactions?format=json');
    if (!data?.txs) return '[Whale alerts unavailable]';
    const large = data.txs
      .map(tx => ({ hash: tx.hash?.slice(0, 12), value: tx.out?.reduce((s, o) => s + (o.value || 0), 0) / 1e8 }))
      .filter(tx => tx.value > 10)
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
    const lines = ['=== BTC WHALE TRANSACTIONS (>10 BTC) ===', ''];
    for (const tx of large) {
      lines.push(`• ${tx.hash}... — ${tx.value.toFixed(2)} BTC`);
    }
    return lines.join('\n');
  } catch (e) { return '[Whale alerts unavailable: ' + e.message + ']'; }
}

async function fetchGas() {
  try {
    const data = await httpsGet('https://api.etherscan.io/api?module=gastracker&action=gasoracle');
    if (data?.result?.SafeGasPrice) {
      const r = data.result;
      return `=== ETH GAS TRACKER ===\n• Safe: ${r.SafeGasPrice} gwei | Standard: ${r.ProposeGasPrice} gwei | Fast: ${r.FastGasPrice} gwei`;
    }
    return '[ETH gas data unavailable]';
  } catch (e) { return '[ETH gas unavailable: ' + e.message + ']'; }
}

// ── Source registry ──
const SOURCE_MAP = {
  crypto: fetchCrypto,
  crypto_trending: fetchCryptoTrending,
  crypto_gainers: fetchCryptoGainers,
  binance: fetchBinance,
  binance_funding: fetchBinanceFunding,
  binance_oi: fetchBinanceOI,
  binance_longshort: fetchBinanceLongShort,
  dex: fetchDexScreener,
  polymarket: fetchPolymarket,
  kalshi: fetchKalshi,
  manifold: fetchManifold,
  metaculus: fetchMetaculus,
  defi: fetchDefi,
  defi_yields: fetchDefiYields,
  defi_stables: fetchDefiStablecoins,
  liquidations: fetchLiquidations,
  feargreed: fetchFearGreed,
  reddit: fetchReddit,
  hackernews: fetchHackernews,
  news: fetchNews,
  stocks: fetchStocks,
  treasury: fetchTreasury,
  whales: fetchWhaleAlerts,
  gas: fetchGas,
};

// ── OpenFang skill interface ──

function activate(ctx) {
  ctx.log?.('info', `Market Data Pro: ${Object.keys(SOURCE_MAP).length} sources available`);
}

const tools = {
  async fetch_crypto() { return fetchCrypto(); },
  async fetch_crypto_trending() { return fetchCryptoTrending(); },
  async fetch_crypto_gainers() { return fetchCryptoGainers(); },
  async fetch_binance() { return fetchBinance(); },
  async fetch_binance_funding() { return fetchBinanceFunding(); },
  async fetch_binance_oi() { return fetchBinanceOI(); },
  async fetch_binance_longshort() { return fetchBinanceLongShort(); },
  async fetch_dex_screener() { return fetchDexScreener(); },
  async fetch_polymarket() { return fetchPolymarket(); },
  async fetch_kalshi() { return fetchKalshi(); },
  async fetch_manifold() { return fetchManifold(); },
  async fetch_metaculus() { return fetchMetaculus(); },
  async fetch_defi() { return fetchDefi(); },
  async fetch_defi_yields() { return fetchDefiYields(); },
  async fetch_defi_stablecoins() { return fetchDefiStablecoins(); },
  async fetch_liquidations() { return fetchLiquidations(); },
  async fetch_fear_greed() { return fetchFearGreed(); },
  async fetch_reddit(params) { return fetchReddit(params); },
  async fetch_hackernews() { return fetchHackernews(); },
  async fetch_news(params) { return fetchNews(params); },
  async fetch_stocks() { return fetchStocks(); },
  async fetch_treasury() { return fetchTreasury(); },
  async fetch_whale_alerts() { return fetchWhaleAlerts(); },
  async fetch_gas() { return fetchGas(); },

  async fetch_all({ sources } = {}) {
    const requested = sources && sources !== 'all'
      ? sources.split(',').map(s => s.trim())
      : Object.keys(SOURCE_MAP);

    const results = await Promise.allSettled(
      requested.map(s => SOURCE_MAP[s] ? SOURCE_MAP[s]() : Promise.resolve(`[Unknown source: ${s}]`))
    );

    let data = results
      .map(r => r.status === 'fulfilled' ? r.value : `[Fetch failed: ${r.reason?.message}]`)
      .join('\n\n');

    // Hard limit ~10K chars for local model context
    if (data.length > 10000) {
      data = data.slice(0, 10000) + '\n\n[... data truncated ...]';
    }
    return data;
  },
};

module.exports = { activate, tools, SOURCE_MAP };
