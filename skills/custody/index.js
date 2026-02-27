/**
 * ExoClaw Custody Skill — HD wallet management for agent divisions.
 * Generates deterministic wallets from a master mnemonic.
 * Each division gets a child wallet. Private keys derived on-demand, never stored.
 *
 * OpenFang skill interface: exports activate(ctx) and tool handlers.
 */

const { ethers } = require('ethers');

// Optional multi-chain deps
let _solanaWeb3, _ed25519, _bs58, _bitcoin, _ecc, _bip32;
try { _solanaWeb3 = require('@solana/web3.js'); } catch {}
try { _ed25519 = require('ed25519-hd-key'); } catch {}
try { _bs58 = require('bs58'); } catch {}
try { _bitcoin = require('bitcoinjs-lib'); _ecc = require('tiny-secp256k1'); _bip32 = require('bip32'); } catch {}

const DIVISION_INDEX = {
  'treasury':        0,
  'money-business':  1,
  'crypto-division': 2,
  'speculation':     3,
  'news-division':   4,
  'extermination':   5,
  'trading':         6,
  'games':           7,
  'development':     8,
  'boss':            9,
  'art':             10,
};

function resolveRpc(envKey, alchemyPath, freeRpc) {
  if (process.env[envKey]) return process.env[envKey];
  if (process.env.ALCHEMY_API_KEY) return `https://${alchemyPath}.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`;
  return freeRpc;
}

const CHAINS = {
  ethereum: { rpc: resolveRpc('ETHEREUM_RPC_URL', 'eth-mainnet', 'https://eth.llamarpc.com'), chainId: 1, symbol: 'ETH', type: 'evm' },
  base:     { rpc: resolveRpc('BASE_RPC_URL', 'base-mainnet', 'https://base.llamarpc.com'), chainId: 8453, symbol: 'ETH', type: 'evm' },
  polygon:  { rpc: resolveRpc('POLYGON_RPC_URL', 'polygon-mainnet', 'https://polygon.llamarpc.com'), chainId: 137, symbol: 'MATIC', type: 'evm' },
  solana:   { rpc: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', symbol: 'SOL', type: 'solana' },
  bitcoin:  { symbol: 'BTC', type: 'bitcoin' },
  tron:     { rpc: 'https://api.trongrid.io', symbol: 'TRX', type: 'tron' },
};

let masterMnemonic = null;

// ── Retry wrapper ──
async function withRpcRetry(fn, retries = 3, delayMs = 2000) {
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (e) {
      const msg = e.message || '';
      if ((msg.includes('429') || msg.includes('rate limit') || msg.includes('SERVER_ERROR')) && i < retries - 1) {
        await new Promise(r => setTimeout(r, delayMs * (i + 1)));
        continue;
      }
      throw e;
    }
  }
}

// ── Address derivation ──

function getAddress(index) {
  if (!masterMnemonic) return null;
  const path = `m/44'/60'/0'/0/${index}`;
  return ethers.HDNodeWallet.fromPhrase(masterMnemonic, '', path).address;
}

function getSolanaAddress(index) {
  if (!masterMnemonic || !_ed25519 || !_solanaWeb3 || !_bs58) return null;
  try {
    const seed = ethers.Mnemonic.fromPhrase(masterMnemonic).computeSeed();
    const path = `m/44'/501'/${index}'/0'`;
    const derived = _ed25519.derivePath(path, Buffer.from(seed).toString('hex'));
    return _solanaWeb3.Keypair.fromSeed(derived.key).publicKey.toBase58();
  } catch { return null; }
}

function _getSolanaKeypair(index) {
  if (!masterMnemonic || !_ed25519 || !_solanaWeb3) throw new Error('Solana libs not available');
  const seed = ethers.Mnemonic.fromPhrase(masterMnemonic).computeSeed();
  const path = `m/44'/501'/${index}'/0'`;
  const derived = _ed25519.derivePath(path, Buffer.from(seed).toString('hex'));
  return _solanaWeb3.Keypair.fromSeed(derived.key);
}

function getBitcoinAddress(index) {
  if (!masterMnemonic || !_bitcoin || !_ecc || !_bip32) return null;
  try {
    const BIP32 = _bip32.BIP32Factory(_ecc);
    const seed = ethers.Mnemonic.fromPhrase(masterMnemonic).computeSeed();
    const root = BIP32.fromSeed(Buffer.from(seed).subarray(0, 64));
    const child = root.derivePath(`m/84'/0'/0'/0/${index}`);
    return _bitcoin.payments.p2wpkh({ pubkey: Buffer.from(child.publicKey) }).address;
  } catch { return null; }
}

function getTronAddress(index) {
  if (!masterMnemonic) return null;
  try {
    const path = `m/44'/195'/0'/0/${index}`;
    const wallet = ethers.HDNodeWallet.fromPhrase(masterMnemonic, '', path);
    const evmAddr = wallet.address.toLowerCase().replace('0x', '');
    const addrBytes = Buffer.from('41' + evmAddr, 'hex');
    const hash1 = ethers.sha256(addrBytes);
    const hash2 = ethers.sha256(hash1);
    const checksum = hash2.slice(2, 10);
    const fullAddr = Buffer.concat([addrBytes, Buffer.from(checksum, 'hex')]);
    if (_bs58) return _bs58.default ? _bs58.default.encode(fullAddr) : _bs58.encode(fullAddr);
    return 'T' + evmAddr.slice(0, 33);
  } catch { return null; }
}

function getMultiChainAddresses(index) {
  const addrs = { ethereum: getAddress(index) };
  const sol = getSolanaAddress(index);
  if (sol) addrs.solana = sol;
  const btc = getBitcoinAddress(index);
  if (btc) addrs.bitcoin = btc;
  const trx = getTronAddress(index);
  if (trx) addrs.tron = trx;
  return addrs;
}

function getWalletForDivision(division) {
  const index = DIVISION_INDEX[division];
  if (index === undefined) return null;
  return { division, index, address: getAddress(index), addresses: getMultiChainAddresses(index) };
}

function getAllWallets() {
  if (!masterMnemonic) return [];
  return Object.entries(DIVISION_INDEX).map(([division, index]) => ({
    division, index, address: getAddress(index), addresses: getMultiChainAddresses(index),
  }));
}

function _getSigner(index, chain = 'base') {
  if (!masterMnemonic) throw new Error('Custody not initialized');
  const chainCfg = CHAINS[chain];
  if (!chainCfg) throw new Error('Unknown chain: ' + chain);
  const path = `m/44'/60'/0'/0/${index}`;
  const hdWallet = ethers.HDNodeWallet.fromPhrase(masterMnemonic, '', path);
  return hdWallet.connect(new ethers.JsonRpcProvider(chainCfg.rpc));
}

// ── Balance ──

async function getBalance(division, chain = 'base') {
  if (chain === 'solana') return getSolanaBalance(division);
  const info = getWalletForDivision(division);
  if (!info) throw new Error('Unknown division: ' + division);
  const chainCfg = CHAINS[chain];
  if (!chainCfg) throw new Error('Unknown chain: ' + chain);

  if (chainCfg.type === 'bitcoin') {
    const addr = info.addresses?.bitcoin;
    if (!addr) return { division, address: null, chain, symbol: 'BTC', balance: '0' };
    try {
      const res = await fetch(`https://blockchain.info/q/addressbalance/${addr}`, { signal: AbortSignal.timeout(10000) });
      const sats = parseInt(await res.text()) || 0;
      return { division, address: addr, chain, symbol: 'BTC', balance: (sats / 1e8).toFixed(8) };
    } catch {
      return { division, address: addr, chain, symbol: 'BTC', balance: '0', note: 'fetch failed' };
    }
  }

  if (chainCfg.type !== 'evm') {
    return { division, address: info.address, chain, symbol: chainCfg.symbol, balance: '0', note: `${chain} not implemented` };
  }

  return withRpcRetry(async () => {
    const provider = new ethers.JsonRpcProvider(chainCfg.rpc);
    const balance = await provider.getBalance(info.address);
    return { division, address: info.address, chain, symbol: chainCfg.symbol, balance: ethers.formatEther(balance) };
  });
}

async function getSolanaBalance(division) {
  if (!_solanaWeb3) throw new Error('Solana SDK not available');
  const info = getWalletForDivision(division);
  if (!info?.addresses?.solana) throw new Error('No Solana address for: ' + division);
  const conn = new _solanaWeb3.Connection(CHAINS.solana.rpc);
  const lamports = await conn.getBalance(new _solanaWeb3.PublicKey(info.addresses.solana));
  return { division, address: info.addresses.solana, chain: 'solana', symbol: 'SOL', balance: (lamports / 1e9).toFixed(9) };
}

// ── Transfers ──

async function transfer(fromDivision, toAddress, amountEth, chain = 'base', reason = '') {
  const fromIndex = DIVISION_INDEX[fromDivision];
  if (fromIndex === undefined) throw new Error('Unknown division: ' + fromDivision);
  const signer = _getSigner(fromIndex, chain);
  const amountWei = ethers.parseEther(amountEth.toString());
  const balance = await signer.provider.getBalance(signer.address);
  if (balance < amountWei) throw new Error(`Insufficient balance: have ${ethers.formatEther(balance)}, need ${amountEth}`);
  const tx = await signer.sendTransaction({ to: toAddress, value: amountWei });
  return { txHash: tx.hash, from: signer.address, to: toAddress, amount: amountEth, chain };
}

async function transferSolana(fromDivision, toAddress, amountSol) {
  if (!_solanaWeb3) throw new Error('Solana SDK not available');
  const fromIndex = DIVISION_INDEX[fromDivision];
  if (fromIndex === undefined) throw new Error('Unknown division: ' + fromDivision);
  const keypair = _getSolanaKeypair(fromIndex);
  const conn = new _solanaWeb3.Connection(CHAINS.solana.rpc);
  const tx = new _solanaWeb3.Transaction().add(
    _solanaWeb3.SystemProgram.transfer({
      fromPubkey: keypair.publicKey,
      toPubkey: new _solanaWeb3.PublicKey(toAddress),
      lamports: Math.round(amountSol * 1e9),
    })
  );
  const sig = await _solanaWeb3.sendAndConfirmTransaction(conn, tx, [keypair]);
  return { txSig: sig, from: keypair.publicKey.toBase58(), to: toAddress, amount: amountSol, chain: 'solana' };
}

async function transferBetweenDivisions(fromDivision, toDivision, amountEth, chain = 'base') {
  const toInfo = getWalletForDivision(toDivision);
  if (!toInfo) throw new Error('Unknown target division: ' + toDivision);
  return transfer(fromDivision, toInfo.address, amountEth, chain, `${fromDivision} → ${toDivision}`);
}

// ── OpenFang skill interface ──

function activate(ctx) {
  masterMnemonic = process.env.CUSTODY_MNEMONIC || null;
  if (!masterMnemonic) {
    ctx.log?.('warn', 'No CUSTODY_MNEMONIC — wallet features disabled');
    return;
  }
  try {
    ethers.Mnemonic.fromPhrase(masterMnemonic);
    ctx.log?.('info', 'Custody initialized');
  } catch (e) {
    ctx.log?.('error', 'Invalid mnemonic: ' + e.message);
    masterMnemonic = null;
  }
}

// Tool handlers
const tools = {
  async derive_wallet({ division, chain }) {
    const info = getWalletForDivision(division);
    if (!info) throw new Error('Unknown division: ' + division);
    if (chain && chain !== 'all') {
      const addrMap = { ethereum: getAddress, solana: getSolanaAddress, bitcoin: getBitcoinAddress, tron: getTronAddress };
      const fn = addrMap[chain];
      return fn ? { division, chain, address: fn(info.index) } : { division, chain, address: info.address };
    }
    return info;
  },

  async check_balance({ division, chain = 'base' }) {
    return getBalance(division, chain);
  },

  async list_wallets() {
    return getAllWallets();
  },

  async transfer({ from_division, to_address, amount, chain = 'base', reason }) {
    if (chain === 'solana') return transferSolana(from_division, to_address, parseFloat(amount));
    return transfer(from_division, to_address, amount, chain, reason);
  },

  async transfer_between_divisions({ from_division, to_division, amount, chain = 'base' }) {
    return transferBetweenDivisions(from_division, to_division, amount, chain);
  },

  async distribute_treasury({ chain = 'base', reserve_percent = 0.2 }) {
    if (!masterMnemonic) throw new Error('Custody not initialized');
    const treasuryBalance = await getBalance('treasury', chain);
    const balanceEth = parseFloat(treasuryBalance.balance);
    if (balanceEth <= 0) throw new Error('Treasury is empty');
    const distributable = balanceEth * (1 - reserve_percent);
    if (distributable <= 0.0001) throw new Error('Nothing to distribute after reserve');

    // Equal distribution (CLAW-weighted requires DB access from brain-orchestrator)
    const divisions = Object.keys(DIVISION_INDEX).filter(d => d !== 'treasury');
    const perDiv = distributable / divisions.length;
    const results = [];
    for (const div of divisions) {
      if (perDiv < 0.00001) continue;
      try {
        const tx = await transfer('treasury', getAddress(DIVISION_INDEX[div]), perDiv, chain);
        results.push({ division: div, amount: perDiv, txHash: tx.txHash });
      } catch (e) {
        results.push({ division: div, amount: perDiv, error: e.message });
      }
    }
    return { chain, treasuryBalance: balanceEth, distributed: distributable, reserve: balanceEth * reserve_percent, results };
  },
};

module.exports = { activate, tools, CHAINS, DIVISION_INDEX, _getSigner, _getSolanaKeypair, getWalletForDivision, getAllWallets, getBalance };
