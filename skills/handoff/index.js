/**
 * ExoClaw Handoff — Agent-to-agent propagation with depth limits and cooldowns.
 */

const MAX_DEPTH = 3;
const COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

const activeHandoffs = new Map(); // key: "from->to", value: { lastTriggered, depth }

function activate(ctx) {
  ctx.log?.('info', 'Handoff skill ready');
}

const tools = {
  async trigger_handoff({ from_agent, to_agent, context }) {
    const key = `${from_agent}->${to_agent}`;
    const existing = activeHandoffs.get(key);

    // Cooldown check
    if (existing && Date.now() - existing.lastTriggered < COOLDOWN_MS) {
      const remaining = Math.round((COOLDOWN_MS - (Date.now() - existing.lastTriggered)) / 1000);
      return { triggered: false, reason: `Cooldown: ${remaining}s remaining`, key };
    }

    // Depth check
    const depth = (existing?.depth || 0) + 1;
    if (depth > MAX_DEPTH) {
      return { triggered: false, reason: `Max depth ${MAX_DEPTH} reached`, key, depth };
    }

    activeHandoffs.set(key, { lastTriggered: Date.now(), depth, context });

    return {
      triggered: true,
      key,
      depth,
      from: from_agent,
      to: to_agent,
      contextLength: context?.length || 0,
    };
  },

  async handoff_status() {
    const entries = [];
    for (const [key, val] of activeHandoffs) {
      const cooldownRemaining = Math.max(0, Math.round((COOLDOWN_MS - (Date.now() - val.lastTriggered)) / 1000));
      entries.push({ key, depth: val.depth, cooldownRemaining, lastTriggered: new Date(val.lastTriggered).toISOString() });
    }
    return { active: entries.length, handoffs: entries };
  },
};

module.exports = { activate, tools };
