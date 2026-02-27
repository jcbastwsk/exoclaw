/**
 * SpaceBot Cortex — Ambient cross-agent awareness.
 * Aggregates recent agent reports, extracts key signals, generates compact briefings.
 *
 * OpenFang skill: exports activate(ctx) and tool handlers.
 */

// ── In-memory briefing store ──
// Briefings are stored in memory and optionally persisted if a memory skill is available.
let latestBriefing = null;
let briefingHistory = [];
const MAX_HISTORY = 50;

// ── Signal extraction ──

// Patterns that indicate actionable signals in agent reports
const SIGNAL_PATTERNS = [
  { pattern: /(?:price|value)\s+(?:surged?|dropped?|crashed?|pumped?|dumped?|spiked?|fell)\b/i, type: 'price_move' },
  { pattern: /(?:breaking|urgent|alert|warning|critical)\b/i, type: 'alert' },
  { pattern: /(?:opportunity|arbitrage|mispriced|undervalued|overvalued)\b/i, type: 'opportunity' },
  { pattern: /(?:risk|danger|concern|threat|vulnerability)\b/i, type: 'risk' },
  { pattern: /(?:trend|momentum|reversal|breakout|breakdown)\b/i, type: 'trend' },
  { pattern: /(?:prediction|forecast|expect|anticipate|likely)\b/i, type: 'prediction' },
  { pattern: /(?:consensus|majority|agreement|divergence|disagreement)\b/i, type: 'sentiment' },
  { pattern: /(?:volume|liquidity|flow|inflow|outflow)\b/i, type: 'flow' },
  { pattern: /(?:regulation|legal|sec|government|policy|ban)\b/i, type: 'regulatory' },
  { pattern: /\b(?:\d+%|\$[\d,.]+[BMK]?)\b/, type: 'quantitative' },
];

function extractSignals(text) {
  const signals = [];
  const sentences = text.split(/[.!?\n]+/).map(s => s.trim()).filter(Boolean);

  for (const sentence of sentences) {
    for (const { pattern, type } of SIGNAL_PATTERNS) {
      if (pattern.test(sentence)) {
        signals.push({
          type,
          text: sentence.slice(0, 200), // cap length
          strength: calculateSignalStrength(sentence),
        });
        break; // one signal type per sentence
      }
    }
  }

  return signals;
}

function calculateSignalStrength(text) {
  let strength = 0.5;

  // Boost for urgency keywords
  if (/\b(?:breaking|urgent|critical|immediate)\b/i.test(text)) strength += 0.3;

  // Boost for quantitative data
  if (/\b\d+%\b/.test(text)) strength += 0.1;
  if (/\$[\d,.]+[BMK]/i.test(text)) strength += 0.1;

  // Boost for exclamation or caps emphasis
  if (/[A-Z]{3,}/.test(text)) strength += 0.05;

  return Math.min(1.0, strength);
}

// ── Briefing generation ──

function generateBriefing(reports, maxSignals = 10, focusAreas = null) {
  const now = new Date().toISOString();

  // Parse reports
  let reportList;
  try {
    reportList = typeof reports === 'string' ? JSON.parse(reports) : reports;
  } catch (e) {
    return { error: 'Invalid reports JSON: ' + e.message };
  }

  if (!Array.isArray(reportList) || reportList.length === 0) {
    return { error: 'Reports must be a non-empty array of {agent, content, timestamp}' };
  }

  // Extract signals from all reports
  const allSignals = [];
  const agentSummaries = [];

  for (const report of reportList) {
    const { agent = 'unknown', content = '', timestamp = now } = report;

    if (!content.trim()) continue;

    const signals = extractSignals(content);
    for (const sig of signals) {
      sig.agent = agent;
      sig.timestamp = timestamp;
      allSignals.push(sig);
    }

    // Generate per-agent summary (first 2 sentences or 150 chars)
    const sentences = content.split(/[.!?]+/).filter(s => s.trim());
    const summary = sentences.slice(0, 2).join('. ').trim().slice(0, 150);
    agentSummaries.push({ agent, summary: summary || '(no actionable content)', signal_count: signals.length });
  }

  // Filter by focus areas if specified
  let filteredSignals = allSignals;
  if (focusAreas) {
    const areas = (typeof focusAreas === 'string' ? focusAreas.split(',') : focusAreas).map(a => a.trim().toLowerCase());
    filteredSignals = allSignals.filter(s => {
      const txt = s.text.toLowerCase();
      return areas.some(area => txt.includes(area));
    });
    // If focus filter removes everything, fall back to all signals
    if (filteredSignals.length === 0) filteredSignals = allSignals;
  }

  // Deduplicate similar signals (by text similarity)
  const uniqueSignals = deduplicateSignals(filteredSignals);

  // Rank by strength and take top N
  uniqueSignals.sort((a, b) => b.strength - a.strength);
  const topSignals = uniqueSignals.slice(0, maxSignals);

  // Group signals by type for the briefing
  const signalGroups = {};
  for (const sig of topSignals) {
    if (!signalGroups[sig.type]) signalGroups[sig.type] = [];
    signalGroups[sig.type].push(sig);
  }

  // Build the briefing text
  const lines = [
    `=== CORTEX BRIEFING ===`,
    `Generated: ${now}`,
    `Sources: ${reportList.length} agents | Signals: ${allSignals.length} total, ${topSignals.length} key`,
    '',
  ];

  // Top signals by category
  for (const [type, sigs] of Object.entries(signalGroups)) {
    lines.push(`--- ${type.toUpperCase()} ---`);
    for (const sig of sigs) {
      const strength = '!'.repeat(Math.ceil(sig.strength * 3));
      lines.push(`  [${strength}] (${sig.agent}) ${sig.text}`);
    }
    lines.push('');
  }

  // Agent activity summary
  lines.push('--- AGENT ACTIVITY ---');
  for (const as of agentSummaries) {
    lines.push(`  ${as.agent}: ${as.summary} (${as.signal_count} signals)`);
  }

  const briefingText = lines.join('\n');

  // Store the briefing
  const briefingObj = {
    text: briefingText,
    generated_at: now,
    source_count: reportList.length,
    signal_count: topSignals.length,
    total_signals: allSignals.length,
    signals: topSignals,
    agent_summaries: agentSummaries,
  };

  latestBriefing = briefingObj;
  briefingHistory.push(briefingObj);
  if (briefingHistory.length > MAX_HISTORY) {
    briefingHistory = briefingHistory.slice(-MAX_HISTORY);
  }

  return briefingObj;
}

function deduplicateSignals(signals) {
  const unique = [];
  const seen = new Set();

  for (const sig of signals) {
    // Simple dedup key: first 50 chars normalized
    const key = sig.text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(sig);
    }
  }

  return unique;
}

// ── OpenFang skill interface ──

function activate(ctx) {
  ctx?.log?.('info', `SpaceBot Cortex activated: ambient cross-agent awareness ready (${briefingHistory.length} briefings in history)`);
}

const tools = {
  generate_briefing(params) {
    const { reports, max_signals = 10, focus_areas = null } = params;

    if (!reports) {
      return JSON.stringify({ error: 'reports parameter is required (JSON array of {agent, content, timestamp})' });
    }

    const result = generateBriefing(reports, max_signals, focus_areas);

    if (result.error) {
      return JSON.stringify({ error: result.error });
    }

    return JSON.stringify({
      generated_at: result.generated_at,
      source_count: result.source_count,
      signal_count: result.signal_count,
      total_signals: result.total_signals,
      briefing: result.text,
      signals: result.signals.map(s => ({
        type: s.type,
        agent: s.agent,
        strength: Math.round(s.strength * 100) / 100,
        text: s.text,
      })),
      agent_summaries: result.agent_summaries,
    });
  },

  get_briefing(params) {
    const { max_age_minutes = 60 } = params;

    if (!latestBriefing) {
      return JSON.stringify({ error: 'No briefing available yet. Call generate_briefing first.' });
    }

    const ageMs = Date.now() - new Date(latestBriefing.generated_at).getTime();
    const ageMinutes = ageMs / 60000;

    if (ageMinutes > max_age_minutes) {
      return JSON.stringify({
        error: `Latest briefing is ${Math.round(ageMinutes)} minutes old (max: ${max_age_minutes}). Generate a new one.`,
        stale_briefing_at: latestBriefing.generated_at,
      });
    }

    return JSON.stringify({
      age_minutes: Math.round(ageMinutes * 10) / 10,
      generated_at: latestBriefing.generated_at,
      source_count: latestBriefing.source_count,
      signal_count: latestBriefing.signal_count,
      briefing: latestBriefing.text,
      history_count: briefingHistory.length,
    });
  },
};

module.exports = { activate, tools };
