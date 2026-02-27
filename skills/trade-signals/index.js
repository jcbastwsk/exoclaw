/**
 * ExoClaw Trade Signals — Parse, store, and enforce risk on trade signals.
 */

const SIGNAL_ELIGIBLE_DIVISIONS = ['finance', 'executive', 'strategy'];

const DEFAULT_RISK_LIMITS = {
  finance:    { dailyBudgetUsd: 100, maxTradeSizeUsd: 50, maxOpenPositions: 5 },
  executive:  { dailyBudgetUsd: 50,  maxTradeSizeUsd: 25, maxOpenPositions: 3 },
  strategy:   { dailyBudgetUsd: 50,  maxTradeSizeUsd: 25, maxOpenPositions: 3 },
};

let signals = []; // in-memory until DB is wired

function activate(ctx) {
  ctx.log?.('info', 'Trade Signals skill ready');
}

const tools = {
  async parse_signals({ text, agent_id, division }) {
    const parsed = [];
    const regex = /<SIGNALS>\s*([\s\S]*?)\s*<\/SIGNALS>/g;
    let match;
    while ((match = regex.exec(text)) !== null) {
      try {
        const arr = JSON.parse(match[1]);
        const items = Array.isArray(arr) ? arr : [arr];
        for (const sig of items) {
          if (!sig.type) continue;
          const entry = {
            id: `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            agentId: agent_id,
            division: division || 'unknown',
            type: sig.type,
            asset: sig.asset || null,
            chain: sig.chain || null,
            direction: sig.direction || null,
            size: sig.size || null,
            sizeUsd: sig.sizeUsd || 0,
            confidence: sig.confidence || 0.5,
            params: sig.params || {},
            status: 'pending',
            created: new Date().toISOString(),
          };
          signals.push(entry);
          parsed.push(entry);
        }
      } catch (e) {
        // Skip malformed signal JSON
      }
    }
    return { count: parsed.length, signals: parsed };
  },

  async store_signal({ type, asset, chain, direction, size_usd, confidence, params }) {
    const entry = {
      id: `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type, asset, chain, direction, sizeUsd: size_usd || 0, confidence,
      params: params || {}, status: 'pending', created: new Date().toISOString(),
    };
    signals.push(entry);
    return entry;
  },

  async enforce_risk({ division, size_usd }) {
    const limits = DEFAULT_RISK_LIMITS[division] || DEFAULT_RISK_LIMITS.finance;
    const openCount = signals.filter(s => s.division === division && s.status === 'open').length;
    const todaySpent = signals
      .filter(s => s.division === division && s.status !== 'rejected' && s.created?.startsWith(new Date().toISOString().slice(0, 10)))
      .reduce((sum, s) => sum + (s.sizeUsd || 0), 0);

    const checks = {
      withinDailyBudget: todaySpent + size_usd <= limits.dailyBudgetUsd,
      withinTradeSize: size_usd <= limits.maxTradeSizeUsd,
      withinPositionLimit: openCount < limits.maxOpenPositions,
    };
    const approved = checks.withinDailyBudget && checks.withinTradeSize && checks.withinPositionLimit;
    return { approved, checks, limits, currentDailySpend: todaySpent, openPositions: openCount };
  },
};

module.exports = { activate, tools };
