/**
 * ExoClaw Brain Orchestrator — Meta-orchestrator for the EXO cluster.
 * 60s tick loop: cluster health, agent health, signal processing, memory maintenance.
 */

const PRIMARY_MODEL = 'mlx-community/gpt-oss-20b-MXFP4-Q8';
const FALLBACK_MODEL = 'mlx-community/Qwen2.5-7B-Instruct-4bit';
const EXO_API = process.env.EXO_API || 'http://localhost:52415';

let clusterState = null;
let tickCount = 0;
let lastTickTime = null;
let tickErrors = 0;
let directives = [];
let tickInterval = null;

async function getClusterState() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${EXO_API}/state`, { signal: controller.signal });
    clearTimeout(timeout);

    if (!res.ok) return getClusterStateFallback();
    const state = await res.json();
    const instances = state.instances || {};
    const models = Object.keys(instances).map(id => {
      const inst = instances[id];
      const ring = inst.MlxRingInstance || inst;
      const shards = ring.shard_assignments || ring.shardAssignments || {};
      return { instanceId: id, modelId: shards.model_id || shards.modelId || id };
    });
    const nodeIdentities = state.node_identities || state.nodeIdentities || {};
    const nodeMemory = state.node_memory || state.nodeMemory || {};
    return {
      online: true,
      nodeCount: Object.keys(nodeIdentities).length,
      nodes: Object.keys(nodeIdentities),
      models,
      totalMemoryGB: Object.values(nodeMemory).reduce((sum, n) => sum + ((n.total?.in_bytes || n.total?.inBytes || 0) / (1024 ** 3)), 0),
    };
  } catch {
    return getClusterStateFallback();
  }
}

async function getClusterStateFallback() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${EXO_API}/v1/models`, { signal: controller.signal });
    clearTimeout(timeout);
    const data = await res.json();
    return {
      online: true, nodeCount: 0, nodes: [],
      models: (data.data || []).map(m => ({ instanceId: m.id, modelId: m.id })),
      totalMemoryGB: 0,
    };
  } catch {
    return { online: false, nodeCount: 0, nodes: [], models: [], totalMemoryGB: 0 };
  }
}

async function tick() {
  tickCount++;
  lastTickTime = new Date().toISOString();
  try {
    clusterState = await getClusterState();
    tickErrors = 0;
  } catch (err) {
    tickErrors++;
  }
}

function activate(ctx) {
  ctx.log?.('info', 'Brain Orchestrator starting');
  // Initial tick after 5s
  setTimeout(() => tick(), 5000);
  // Then every 60s
  tickInterval = setInterval(() => tick(), 60000);
}

function deactivate() {
  if (tickInterval) clearInterval(tickInterval);
}

const tools = {
  async brain_tick() {
    await tick();
    return {
      tick: tickCount,
      time: lastTickTime,
      cluster: clusterState,
      errors: tickErrors,
    };
  },

  async brain_state() {
    return {
      tickCount,
      lastTickTime,
      tickErrors,
      cluster: clusterState,
      directives,
      primaryModel: PRIMARY_MODEL,
      fallbackModel: FALLBACK_MODEL,
    };
  },

  async process_signals() {
    // Placeholder — integrates with trade-signals skill
    return { message: 'Signal processing via trade-signals skill', pending: 0 };
  },

  async cluster_status() {
    const state = await getClusterState();
    clusterState = state;
    return state;
  },
};

module.exports = { activate, deactivate, tools };
