/**
 * SpaceBot Compactor — Context window management.
 * Smart truncation that preserves headers and recent content.
 * Priority-based context building: directive > memory > self > scorecard > workers > intel.
 *
 * OpenFang skill: exports activate(ctx) and tool handlers.
 */

// ── Token estimation ──
// ~4 chars per token is a reasonable approximation for English text with mixed code/data.
const CHARS_PER_TOKEN = 4;

function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// ── Section parsing ──
// Sections are delimited by markdown headers (## or ===) or [SECTION_NAME] brackets.
const SECTION_PATTERN = /(?:^|\n)(#{1,3}\s+.+|={3,}\s*.+\s*={3,}|\[[\w\s-]+\])/;

const DEFAULT_PRIORITIES = ['directive', 'memory', 'self', 'scorecard', 'workers', 'intel'];

// Map section names to priority categories
function classifySection(header) {
  const h = header.toLowerCase();
  if (h.includes('directive') || h.includes('instruction') || h.includes('system') || h.includes('goal')) return 'directive';
  if (h.includes('memory') || h.includes('remember') || h.includes('recall')) return 'memory';
  if (h.includes('self') || h.includes('identity') || h.includes('role') || h.includes('persona')) return 'self';
  if (h.includes('score') || h.includes('metric') || h.includes('performance') || h.includes('kpi')) return 'scorecard';
  if (h.includes('worker') || h.includes('agent') || h.includes('team') || h.includes('division')) return 'workers';
  if (h.includes('intel') || h.includes('data') || h.includes('market') || h.includes('news') || h.includes('feed') || h.includes('report')) return 'intel';
  return 'intel'; // default bucket
}

function parseSections(context) {
  const sections = [];
  const lines = context.split('\n');
  let currentHeader = null;
  let currentLines = [];

  for (const line of lines) {
    const isHeader = /^(#{1,3}\s+.+|={3,}\s*.+\s*={3,}|\[[\w\s-]+\])/.test(line.trim());
    if (isHeader) {
      // Flush previous section
      if (currentHeader !== null || currentLines.length > 0) {
        sections.push({
          header: currentHeader,
          content: currentLines.join('\n'),
          category: currentHeader ? classifySection(currentHeader) : 'intel',
        });
      }
      currentHeader = line.trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }

  // Flush last section
  if (currentHeader !== null || currentLines.length > 0) {
    sections.push({
      header: currentHeader,
      content: currentLines.join('\n'),
      category: currentHeader ? classifySection(currentHeader) : 'intel',
    });
  }

  return sections;
}

// ── Smart summarization ──
// Condenses a block of text while preserving key structure.

function summarizeBlock(text, targetChars) {
  if (!text || text.length <= targetChars) return text;

  const lines = text.split('\n').filter(l => l.trim());

  // Strategy 1: If we have bullet points or list items, keep them
  const bullets = lines.filter(l => /^\s*[-*+]|\d+\.\s/.test(l));
  if (bullets.length > 0) {
    let result = '';
    for (const b of bullets) {
      if ((result + b + '\n').length > targetChars) break;
      result += b + '\n';
    }
    if (result.length > 0) return result.trimEnd();
  }

  // Strategy 2: Keep first and last N lines
  const keepLines = Math.max(2, Math.floor(targetChars / 80));
  const half = Math.floor(keepLines / 2);
  const first = lines.slice(0, half);
  const last = lines.slice(-half);

  let result = first.join('\n') + '\n[... compacted ...]\n' + last.join('\n');

  // Final hard truncation if still over budget
  if (result.length > targetChars) {
    result = result.slice(0, targetChars - 20) + '\n[... truncated ...]';
  }

  return result;
}

// ── Priority-based context compaction ──

function compactContext(context, tokenBudget = 4096, priorities = DEFAULT_PRIORITIES, preserveRecent = 3) {
  const charBudget = tokenBudget * CHARS_PER_TOKEN;

  // If already fits, return as-is
  if (context.length <= charBudget) {
    return { compacted: context, compressed: false, ratio: 1.0 };
  }

  const sections = parseSections(context);
  if (sections.length === 0) {
    // No sections detected, just do smart truncation
    const compacted = summarizeBlock(context, charBudget);
    return { compacted, compressed: true, ratio: compacted.length / context.length };
  }

  // Group sections by priority category
  const groups = {};
  for (const p of priorities) groups[p] = [];
  for (const sec of sections) {
    const cat = priorities.includes(sec.category) ? sec.category : priorities[priorities.length - 1];
    if (!groups[cat]) groups[cat] = [];
    groups[cat].push(sec);
  }

  // Allocate budget by priority — higher priority gets more space
  // Priority weights: first gets 30%, second 25%, third 20%, then remaining split
  const weights = [0.30, 0.25, 0.20, 0.10, 0.10, 0.05];
  const budgets = {};
  priorities.forEach((p, i) => {
    budgets[p] = Math.floor(charBudget * (weights[i] || 0.05));
  });

  // Preserve recent items: boost the last N sections regardless of category
  const recentSections = sections.slice(-preserveRecent);
  const recentIds = new Set(recentSections.map((_, i) => sections.length - preserveRecent + i));

  // Build compacted context
  let result = '';
  let usedChars = 0;

  for (const priority of priorities) {
    const secs = groups[priority] || [];
    const budget = budgets[priority];

    if (secs.length === 0) continue;

    const perSection = Math.floor(budget / secs.length);

    for (const sec of secs) {
      const secIdx = sections.indexOf(sec);
      const isRecent = recentIds.has(secIdx);

      // Recent sections get full content if possible
      const sectionBudget = isRecent ? Math.max(perSection * 2, perSection) : perSection;

      let block = '';
      if (sec.header) {
        block += sec.header + '\n';
      }

      const contentBudget = sectionBudget - block.length;
      if (contentBudget > 0) {
        const compacted = isRecent ? sec.content.slice(0, contentBudget) : summarizeBlock(sec.content, contentBudget);
        block += compacted;
      }

      if (usedChars + block.length > charBudget) {
        // Hard stop — add as much as we can
        const remaining = charBudget - usedChars;
        if (remaining > 50) {
          result += block.slice(0, remaining - 20) + '\n[... budget reached ...]';
          usedChars = charBudget;
        }
        break;
      }

      result += block + '\n\n';
      usedChars += block.length + 2;
    }

    if (usedChars >= charBudget) break;
  }

  const compacted = result.trimEnd();
  return {
    compacted,
    compressed: true,
    ratio: Math.round((compacted.length / context.length) * 1000) / 1000,
  };
}

// ── Context stats ──

function getContextStats(context) {
  const sections = parseSections(context);

  const totalTokens = estimateTokens(context);
  const sectionStats = sections.map(sec => {
    const fullText = (sec.header ? sec.header + '\n' : '') + sec.content;
    return {
      header: sec.header || '(no header)',
      category: sec.category,
      tokens: estimateTokens(fullText),
      chars: fullText.length,
      lines: fullText.split('\n').length,
    };
  });

  // Group by category
  const categoryTotals = {};
  for (const s of sectionStats) {
    if (!categoryTotals[s.category]) categoryTotals[s.category] = { tokens: 0, chars: 0, sections: 0 };
    categoryTotals[s.category].tokens += s.tokens;
    categoryTotals[s.category].chars += s.chars;
    categoryTotals[s.category].sections += 1;
  }

  return {
    total_tokens: totalTokens,
    total_chars: context.length,
    total_lines: context.split('\n').length,
    section_count: sections.length,
    sections: sectionStats,
    by_category: categoryTotals,
  };
}

// ── OpenFang skill interface ──

function activate(ctx) {
  ctx?.log?.('info', 'SpaceBot Compactor activated: context window management ready');
}

const tools = {
  compact_context(params) {
    const { context, token_budget = 4096, priorities = null, preserve_recent = 3 } = params;

    if (!context) {
      return JSON.stringify({ error: 'context is required' });
    }

    const priorityList = priorities
      ? priorities.split(',').map(p => p.trim().toLowerCase())
      : DEFAULT_PRIORITIES;

    const result = compactContext(context, token_budget, priorityList, preserve_recent);

    return JSON.stringify({
      original_tokens: estimateTokens(context),
      compacted_tokens: estimateTokens(result.compacted),
      token_budget,
      compressed: result.compressed,
      compression_ratio: result.ratio,
      compacted: result.compacted,
    });
  },

  get_context_stats(params) {
    const { context } = params;

    if (!context) {
      return JSON.stringify({ error: 'context is required' });
    }

    return JSON.stringify(getContextStats(context));
  },
};

module.exports = { activate, tools };
