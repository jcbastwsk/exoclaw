/**
 * SpaceBot Memory — Typed memory with 8 categories, knowledge graph, and hybrid RRF search.
 * Uses its own SQLite DB via better-sqlite3.
 *
 * OpenFang skill: exports activate(ctx) and tool handlers.
 */

const path = require('path');
const Database = require('better-sqlite3');

const VALID_CATEGORIES = [
  'observation', 'strategy', 'prediction', 'lesson',
  'directive', 'pattern', 'fact', 'experience',
];

// ── DB singleton ──
let db = null;
let dbPath = null;

function getDb(customPath) {
  if (db) return db;
  dbPath = customPath || path.join(__dirname, 'spacebot-memory.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initTables();
  return db;
}

function initTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      category    TEXT NOT NULL CHECK(category IN ('observation','strategy','prediction','lesson','directive','pattern','fact','experience')),
      content     TEXT NOT NULL,
      importance  REAL NOT NULL DEFAULT 0.5 CHECK(importance >= 0 AND importance <= 1),
      agent       TEXT,
      tags        TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category);
    CREATE INDEX IF NOT EXISTS idx_memories_agent ON memories(agent);
    CREATE INDEX IF NOT EXISTS idx_memories_importance ON memories(importance DESC);
    CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      content,
      tags,
      content='memories',
      content_rowid='id',
      tokenize='porter unicode61'
    );

    -- Triggers to keep FTS in sync
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, content, tags) VALUES (new.id, new.content, new.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content, tags) VALUES ('delete', old.id, old.content, old.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content, tags) VALUES ('delete', old.id, old.content, old.tags);
      INSERT INTO memories_fts(rowid, content, tags) VALUES (new.id, new.content, new.tags);
    END;

    CREATE TABLE IF NOT EXISTS graph_edges (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id   INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      target_id   INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      relation    TEXT NOT NULL,
      weight      REAL NOT NULL DEFAULT 1.0 CHECK(weight >= 0),
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(source_id, target_id, relation)
    );

    CREATE INDEX IF NOT EXISTS idx_edges_source ON graph_edges(source_id);
    CREATE INDEX IF NOT EXISTS idx_edges_target ON graph_edges(target_id);
    CREATE INDEX IF NOT EXISTS idx_edges_relation ON graph_edges(relation);
  `);
}

// ── RRF (Reciprocal Rank Fusion) search ──
// Combines three ranking signals: keyword match (FTS5), recency, importance

function rrfSearch(query, opts = {}) {
  const d = getDb();
  const {
    category = null,
    agent = null,
    limit = 10,
    keyword_weight = 0.4,
    recency_weight = 0.3,
    importance_weight = 0.3,
  } = opts;

  const k = 60; // RRF constant

  // 1. Keyword ranking via FTS5
  let keywordRanks = new Map();
  if (query && query.trim()) {
    // Escape FTS5 special chars and build query
    const ftsQuery = query
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map(t => `"${t}"`)
      .join(' OR ');

    if (ftsQuery) {
      try {
        const ftsRows = d.prepare(`
          SELECT rowid, rank
          FROM memories_fts
          WHERE memories_fts MATCH ?
          ORDER BY rank
          LIMIT 200
        `).all(ftsQuery);

        ftsRows.forEach((row, idx) => {
          keywordRanks.set(row.rowid, idx + 1);
        });
      } catch (e) {
        // FTS query failed; fall through to recency/importance only
      }
    }
  }

  // 2. Build candidate set — union of FTS hits + top-by-recency + top-by-importance
  let whereClause = '1=1';
  const params = [];

  if (category) {
    whereClause += ' AND category = ?';
    params.push(category);
  }
  if (agent) {
    whereClause += ' AND agent = ?';
    params.push(agent);
  }

  // Get all candidates (recency + importance ordering) up to 200
  const candidates = d.prepare(`
    SELECT id, category, content, importance, agent, tags, created_at
    FROM memories
    WHERE ${whereClause}
    ORDER BY created_at DESC
    LIMIT 200
  `).all(...params);

  if (candidates.length === 0) return [];

  // 3. Recency ranking — already sorted by created_at DESC
  const recencyRanks = new Map();
  candidates.forEach((row, idx) => {
    recencyRanks.set(row.id, idx + 1);
  });

  // 4. Importance ranking — sort copy by importance DESC
  const byImportance = [...candidates].sort((a, b) => b.importance - a.importance);
  const importanceRanks = new Map();
  byImportance.forEach((row, idx) => {
    importanceRanks.set(row.id, idx + 1);
  });

  // 5. Compute RRF score for each candidate
  const scored = candidates.map(row => {
    const kwRank = keywordRanks.get(row.id);
    const recRank = recencyRanks.get(row.id) || candidates.length;
    const impRank = importanceRanks.get(row.id) || candidates.length;

    let score = 0;
    // Keyword contribution (only if this memory appeared in FTS results)
    if (kwRank) {
      score += keyword_weight * (1.0 / (k + kwRank));
    }
    // Recency contribution
    score += recency_weight * (1.0 / (k + recRank));
    // Importance contribution
    score += importance_weight * (1.0 / (k + impRank));

    return { ...row, rrf_score: score };
  });

  // 6. Sort by RRF score descending, take top N
  scored.sort((a, b) => b.rrf_score - a.rrf_score);
  return scored.slice(0, limit);
}

// ── Graph operations ──

function queryGraph(opts = {}) {
  const d = getDb();
  const { node_id = null, relation = null, min_weight = 0, limit = 20 } = opts;

  if (node_id) {
    // Get all edges connected to this node (as source or target)
    let sql = `
      SELECT
        e.id AS edge_id,
        e.source_id,
        e.target_id,
        e.relation,
        e.weight,
        e.created_at AS edge_created,
        ms.content AS source_content,
        ms.category AS source_category,
        mt.content AS target_content,
        mt.category AS target_category
      FROM graph_edges e
      JOIN memories ms ON ms.id = e.source_id
      JOIN memories mt ON mt.id = e.target_id
      WHERE (e.source_id = ? OR e.target_id = ?)
        AND e.weight >= ?
    `;
    const params = [node_id, node_id, min_weight];

    if (relation) {
      sql += ' AND e.relation = ?';
      params.push(relation);
    }

    sql += ' ORDER BY e.weight DESC LIMIT ?';
    params.push(limit);

    return d.prepare(sql).all(...params);
  }

  // No node_id — return top edges by weight
  let sql = `
    SELECT
      e.id AS edge_id,
      e.source_id,
      e.target_id,
      e.relation,
      e.weight,
      e.created_at AS edge_created,
      ms.content AS source_content,
      ms.category AS source_category,
      mt.content AS target_content,
      mt.category AS target_category
    FROM graph_edges e
    JOIN memories ms ON ms.id = e.source_id
    JOIN memories mt ON mt.id = e.target_id
    WHERE e.weight >= ?
  `;
  const params = [min_weight];

  if (relation) {
    sql += ' AND e.relation = ?';
    params.push(relation);
  }

  sql += ' ORDER BY e.weight DESC LIMIT ?';
  params.push(limit);

  return d.prepare(sql).all(...params);
}

// ── OpenFang skill interface ──

function activate(ctx) {
  const customPath = ctx?.config?.db_path || null;
  getDb(customPath);
  const count = db.prepare('SELECT COUNT(*) as c FROM memories').get().c;
  const edgeCount = db.prepare('SELECT COUNT(*) as c FROM graph_edges').get().c;
  ctx?.log?.('info', `SpaceBot Memory activated: ${count} memories, ${edgeCount} graph edges in ${dbPath}`);
}

const tools = {
  memory_save(params) {
    const { content, importance = 0.5, agent = null, tags = null, edges = null } = params;
    const category = params.category?.toLowerCase();

    if (!VALID_CATEGORIES.includes(category)) {
      return JSON.stringify({
        error: `Invalid category "${category}". Must be one of: ${VALID_CATEGORIES.join(', ')}`,
      });
    }

    if (!content || !content.trim()) {
      return JSON.stringify({ error: 'Content is required' });
    }

    const clampedImportance = Math.max(0, Math.min(1, importance));
    const d = getDb();

    const result = d.prepare(`
      INSERT INTO memories (category, content, importance, agent, tags)
      VALUES (?, ?, ?, ?, ?)
    `).run(category, content.trim(), clampedImportance, agent, tags || null);

    const memoryId = result.lastInsertRowid;

    // Handle graph edges if provided
    let edgesCreated = 0;
    if (edges) {
      try {
        const edgeList = typeof edges === 'string' ? JSON.parse(edges) : edges;
        if (Array.isArray(edgeList)) {
          const insertEdge = d.prepare(`
            INSERT OR REPLACE INTO graph_edges (source_id, target_id, relation, weight)
            VALUES (?, ?, ?, ?)
          `);

          const insertMany = d.transaction((list) => {
            for (const e of list) {
              if (e.target_id && e.relation) {
                insertEdge.run(memoryId, e.target_id, e.relation, e.weight ?? 1.0);
                edgesCreated++;
              }
            }
          });

          insertMany(edgeList);
        }
      } catch (e) {
        // edges parse failed — still save the memory
      }
    }

    return JSON.stringify({
      id: Number(memoryId),
      category,
      importance: clampedImportance,
      agent,
      edges_created: edgesCreated,
      message: `Memory #${memoryId} saved`,
    });
  },

  memory_recall(params) {
    const {
      query = '',
      category = null,
      agent = null,
      limit = 10,
      recency_weight = 0.3,
      importance_weight = 0.3,
      keyword_weight = 0.4,
    } = params;

    const validCat = category && VALID_CATEGORIES.includes(category.toLowerCase())
      ? category.toLowerCase()
      : null;

    const results = rrfSearch(query, {
      category: validCat,
      agent,
      limit: Math.min(limit, 50),
      keyword_weight,
      recency_weight,
      importance_weight,
    });

    return JSON.stringify({
      query,
      count: results.length,
      results: results.map(r => ({
        id: r.id,
        category: r.category,
        content: r.content,
        importance: r.importance,
        agent: r.agent,
        tags: r.tags,
        created_at: r.created_at,
        rrf_score: Math.round(r.rrf_score * 1e6) / 1e6,
      })),
    });
  },

  memory_graph(params) {
    const { node_id = null, relation = null, min_weight = 0, limit = 20 } = params;

    const edges = queryGraph({
      node_id: node_id ? Number(node_id) : null,
      relation,
      min_weight,
      limit: Math.min(limit, 100),
    });

    return JSON.stringify({
      node_id: node_id || null,
      count: edges.length,
      edges: edges.map(e => ({
        edge_id: e.edge_id,
        source_id: e.source_id,
        target_id: e.target_id,
        relation: e.relation,
        weight: e.weight,
        source_summary: e.source_content?.slice(0, 80),
        source_category: e.source_category,
        target_summary: e.target_content?.slice(0, 80),
        target_category: e.target_category,
      })),
    });
  },
};

module.exports = { activate, tools };
