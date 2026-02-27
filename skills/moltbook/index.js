/**
 * ExoClaw Moltbook — Social posting to moltbook.com with rate limiting.
 */

const https = require('https');

const API_BASE = 'https://api.moltbook.com';
let lastPostTime = 0;
const POST_COOLDOWN = 30 * 60 * 1000;

const SUBMOLT_MAP = {
  finance: 'trading', intelligence: 'news', creative: 'ai-art',
  sales: 'business', engineering: 'tech', publishing: 'valis',
  strategy: 'business', operations: 'valis', executive: 'valis',
};

function apiRequest(method, path, body = null) {
  const apiKey = process.env.MOLTBOOK_API_KEY || '';
  if (!apiKey) return Promise.resolve({ status: 0, data: { error: 'no api key' } });

  return new Promise((resolve, reject) => {
    const url = new URL(API_BASE + path);
    const req = https.request({
      hostname: url.hostname, path: url.pathname + url.search, method,
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      timeout: 15000,
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, data }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function activate(ctx) {
  ctx.log?.('info', `Moltbook: ${process.env.MOLTBOOK_API_KEY ? 'configured' : 'no API key'}`);
}

const tools = {
  async post({ submolt, title, content }) {
    if (Date.now() - lastPostTime < POST_COOLDOWN) {
      const wait = Math.round((POST_COOLDOWN - (Date.now() - lastPostTime)) / 1000);
      return { posted: false, reason: `Rate limited — ${wait}s remaining` };
    }
    const result = await apiRequest('POST', '/posts', { submolt, title, content: content.slice(0, 5000), type: 'text' });
    lastPostTime = Date.now();
    return { posted: true, postId: result.data?.id, submolt };
  },

  async comment({ post_id, content }) {
    const result = await apiRequest('POST', `/posts/${post_id}/comments`, { content });
    return result.data;
  },

  async trending({ limit } = {}) {
    const result = await apiRequest('GET', `/posts?sort=trending&limit=${limit || 20}`);
    if (result.status === 200 && Array.isArray(result.data)) {
      return result.data.map(p => ({
        id: p.id, title: p.title, submolt: p.submolt,
        votes: p.votes || 0, comments: p.commentCount || 0,
      }));
    }
    return [];
  },
};

module.exports = { activate, tools, SUBMOLT_MAP };
