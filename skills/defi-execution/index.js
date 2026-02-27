/**
 * ExoClaw DeFi Execution — Keyless trading via wallet signatures only.
 * DEX aggregators, Aave V3 lending, Jupiter (Solana), Li.Fi bridging.
 *
 * OpenFang skill: exports activate(ctx) and tool handlers.
 */

const { ethers } = require('ethers');
const https = require('https');
const http = require('http');

let custody; // resolved at activate()

const TOKENS = {
  ethereum: {
    WETH: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    USDT: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    DAI:  '0x6B175474E89094C44Da98b954EedeAC495271d0F',
    ETH:  '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',
  },
  base: {
    WETH: '0x4200000000000000000000000000000000000006',
    USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    ETH:  '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',
  },
  polygon: {
    WMATIC: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270',
    USDC:   '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    USDT:   '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
    MATIC:  '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',
  },
};

const CHAIN_IDS = { ethereum: 1, base: 8453, polygon: 137 };

const AAVE_POOLS = {
  ethereum: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
  base:     '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
  polygon:  '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
};

const AAVE_POOL_ABI = [
  'function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external',
  'function withdraw(address asset, uint256 amount, address to) external returns (uint256)',
  'function getUserAccountData(address user) external view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)',
];

// HTTP helpers
function httpGet(url, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout }, (res) => {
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

function httpPost(url, data, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const mod = urlObj.protocol === 'https:' ? https : http;
    const body = JSON.stringify(data);
    const req = mod.request({
      hostname: urlObj.hostname, port: urlObj.port,
      path: urlObj.pathname + urlObj.search, method: 'POST', timeout,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        try { resolve(JSON.parse(text)); } catch { resolve(text); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(body);
    req.end();
  });
}

// DEX aggregator swap with fallback chain
async function swap(division, chain, srcToken, destToken, amountWei, slippagePct = 1) {
  const divIndex = custody.DIVISION_INDEX[division];
  if (divIndex === undefined) throw new Error('Unknown division: ' + division);
  const signer = custody._getSigner(divIndex, chain);
  const userAddress = signer.address;
  const chainId = CHAIN_IDS[chain];

  let txData, aggregator = '';

  // Try Paraswap
  try {
    const quote = await httpGet(`https://apiv5.paraswap.io/prices?srcToken=${srcToken}&destToken=${destToken}&amount=${amountWei}&srcDecimals=18&destDecimals=18&side=SELL&network=${chainId}&userAddress=${userAddress}`);
    if (!quote.error) {
      const tx = await httpPost(`https://apiv5.paraswap.io/transactions/${chainId}`, {
        srcToken: quote.priceRoute.srcToken, destToken: quote.priceRoute.destToken,
        srcAmount: quote.priceRoute.srcAmount, destAmount: quote.priceRoute.destAmount,
        priceRoute: quote.priceRoute, userAddress, partner: 'exoclaw', slippage: slippagePct * 100,
      });
      txData = { to: tx.to, data: tx.data, value: tx.value || '0', gasLimit: tx.gas };
      aggregator = 'paraswap';
    }
  } catch {}

  // KyberSwap fallback
  if (!txData) {
    try {
      const chainMap = { ethereum: 'ethereum', base: 'base', polygon: 'polygon' };
      const quote = await httpGet(`https://aggregator-api.kyberswap.com/${chainMap[chain]}/api/v1/routes?tokenIn=${srcToken}&tokenOut=${destToken}&amountIn=${amountWei}&saveGas=false&gasInclude=true`);
      if (quote.code === 0 && quote.data?.routeSummary) {
        const built = await httpPost(`https://aggregator-api.kyberswap.com/${chain}/api/v1/route/build`, {
          routeSummary: quote.data.routeSummary, sender: userAddress, recipient: userAddress, slippageTolerance: slippagePct * 100,
        });
        if (built.data) {
          txData = { to: built.data.routerAddress, data: built.data.data, value: built.data.value || '0' };
          aggregator = 'kyberswap';
        }
      }
    } catch {}
  }

  // OpenOcean fallback
  if (!txData) {
    try {
      const chainMap = { ethereum: 'eth', base: 'base', polygon: 'polygon' };
      const quote = await httpGet(`https://open-api.openocean.finance/v3/${chainMap[chain]}/swap_quote?inTokenAddress=${srcToken}&outTokenAddress=${destToken}&amount=${amountWei}&gasPrice=5&slippage=1&account=${userAddress}`);
      if (quote.code === 200 && quote.data) {
        txData = { to: quote.data.to, data: quote.data.data, value: quote.data.value || '0' };
        aggregator = 'openocean';
      }
    } catch {}
  }

  if (!txData) throw new Error('All DEX aggregators failed');

  // Token approval if not native ETH
  const native = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
  if (srcToken.toLowerCase() !== native.toLowerCase()) {
    const erc20 = new ethers.Contract(srcToken, [
      'function allowance(address,address) view returns (uint256)',
      'function approve(address,uint256) returns (bool)',
    ], signer);
    const allowance = await erc20.allowance(userAddress, txData.to);
    if (allowance < BigInt(amountWei)) {
      const approveTx = await erc20.approve(txData.to, ethers.MaxUint256);
      await approveTx.wait();
    }
  }

  const tx = await signer.sendTransaction({
    to: txData.to, data: txData.data, value: txData.value, gasLimit: txData.gasLimit || undefined,
  });

  return { txHash: tx.hash, aggregator, chain, from: userAddress };
}

// ── OpenFang skill interface ──

function activate(ctx) {
  try {
    custody = require('../custody');
  } catch {
    custody = ctx.skills?.custody;
  }
  ctx.log?.('info', 'DeFi Execution ready');
}

const tools = {
  async swap_tokens({ division, chain, src_token, dest_token, amount_wei, slippage_pct }) {
    return swap(division, chain, src_token, dest_token, amount_wei, slippage_pct || 1);
  },

  async get_quote({ chain, src_token, dest_token, amount_wei }) {
    const chainId = CHAIN_IDS[chain];
    if (!chainId) throw new Error('Unsupported chain: ' + chain);
    // Try Paraswap quote only
    const quote = await httpGet(`https://apiv5.paraswap.io/prices?srcToken=${src_token}&destToken=${dest_token}&amount=${amount_wei}&srcDecimals=18&destDecimals=18&side=SELL&network=${chainId}`);
    if (quote.error) throw new Error('Quote failed: ' + JSON.stringify(quote.error));
    return {
      srcAmount: quote.priceRoute?.srcAmount,
      destAmount: quote.priceRoute?.destAmount,
      srcToken: src_token,
      destToken: dest_token,
      chain,
      aggregator: 'paraswap',
    };
  },

  async supply_aave({ division, chain, token_address, amount_wei }) {
    const pool = AAVE_POOLS[chain];
    if (!pool) throw new Error('Aave not available on: ' + chain);
    const divIndex = custody.DIVISION_INDEX[division];
    const signer = custody._getSigner(divIndex, chain);
    const erc20 = new ethers.Contract(token_address, ['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)'], signer);
    const allowance = await erc20.allowance(signer.address, pool);
    if (allowance < BigInt(amount_wei)) {
      const approveTx = await erc20.approve(pool, ethers.MaxUint256);
      await approveTx.wait();
    }
    const aave = new ethers.Contract(pool, AAVE_POOL_ABI, signer);
    const tx = await aave.supply(token_address, amount_wei, signer.address, 0);
    return { txHash: tx.hash, chain, action: 'supply' };
  },

  async withdraw_aave({ division, chain, token_address, amount_wei }) {
    const pool = AAVE_POOLS[chain];
    if (!pool) throw new Error('Aave not available on: ' + chain);
    const divIndex = custody.DIVISION_INDEX[division];
    const signer = custody._getSigner(divIndex, chain);
    const aave = new ethers.Contract(pool, AAVE_POOL_ABI, signer);
    const tx = await aave.withdraw(token_address, amount_wei, signer.address);
    return { txHash: tx.hash, chain, action: 'withdraw' };
  },

  async aave_position({ division, chain }) {
    const pool = AAVE_POOLS[chain];
    if (!pool) throw new Error('Aave not available on: ' + chain);
    const divIndex = custody.DIVISION_INDEX[division];
    const signer = custody._getSigner(divIndex, chain);
    const aave = new ethers.Contract(pool, AAVE_POOL_ABI, signer);
    const data = await aave.getUserAccountData(signer.address);
    return {
      division, chain,
      totalCollateralUSD: ethers.formatUnits(data[0], 8),
      totalDebtUSD: ethers.formatUnits(data[1], 8),
      availableBorrowsUSD: ethers.formatUnits(data[2], 8),
      healthFactor: ethers.formatUnits(data[5], 18),
    };
  },

  async bridge({ from_chain, to_chain, from_token, to_token, amount, division }) {
    const chainIdMap = { ethereum: 1, base: 8453, polygon: 137 };
    const info = custody.getWalletForDivision(division);
    if (!info) throw new Error('Unknown division');
    const quote = await httpGet(`https://li.quest/v1/quote?fromChain=${chainIdMap[from_chain]}&toChain=${chainIdMap[to_chain]}&fromToken=${from_token}&toToken=${to_token}&fromAmount=${amount}&fromAddress=${info.address}`);
    return quote;
  },

  async jupiter_quote({ input_mint, output_mint, amount, slippage_bps }) {
    return httpGet(`https://quote-api.jup.ag/v6/quote?inputMint=${input_mint}&outputMint=${output_mint}&amount=${amount}&slippageBps=${slippage_bps || 100}`);
  },

  async yield_opportunities({ chain } = {}) {
    const data = await httpGet('https://yields.llama.fi/pools');
    if (!data?.data) return [];
    return data.data
      .filter(p => p.chain === (chain || 'Ethereum') && p.tvlUsd > 100000 && p.apy > 0)
      .sort((a, b) => b.apy - a.apy)
      .slice(0, 20)
      .map(p => ({ pool: p.pool, project: p.project, symbol: p.symbol, chain: p.chain, apy: Math.round(p.apy * 100) / 100, tvl: Math.round(p.tvlUsd) }));
  },

  async staking_rates() {
    const data = await httpGet('https://yields.llama.fi/pools');
    if (!data?.data) return {};
    const ethPools = data.data.filter(p => (p.project === 'lido' || p.project === 'rocket-pool') && p.chain === 'Ethereum' && p.symbol.includes('ETH')).slice(0, 5);
    const solPools = data.data.filter(p => (p.project === 'marinade' || p.project === 'jito') && p.chain === 'Solana').slice(0, 5);
    return {
      ethereum: ethPools.map(p => ({ project: p.project, symbol: p.symbol, apy: Math.round(p.apy * 100) / 100 })),
      solana: solPools.map(p => ({ project: p.project, symbol: p.symbol, apy: Math.round(p.apy * 100) / 100 })),
    };
  },

  async polymarket_markets({ query, limit } = {}) {
    return httpGet(`https://gamma-api.polymarket.com/markets?limit=${limit || 10}&active=true&closed=false`);
  },

  async polymarket_buy() {
    throw new Error('Polymarket CLOB trading requires @polymarket/clob-client — install it in this skill to enable');
  },
};

module.exports = { activate, tools, TOKENS, CHAIN_IDS };
