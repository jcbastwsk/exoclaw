/**
 * Message Coalescing — Batch rapid-fire messages before forwarding to an agent.
 * Ring buffer with configurable timeout and max batch size.
 *
 * OpenFang skill: exports activate(ctx) and tool handlers.
 */

// ── Ring buffer implementation ──
// Each channel gets its own ring buffer with a timer.

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_MAX_BATCH = 10;
const MAX_RING_SIZE = 100; // hard cap per channel

class RingBuffer {
  constructor(capacity) {
    this.capacity = capacity;
    this.buffer = new Array(capacity);
    this.head = 0;   // next write position
    this.count = 0;  // current number of items
  }

  push(item) {
    this.buffer[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  drain() {
    if (this.count === 0) return [];

    const items = [];
    // Read from tail to head
    const start = (this.head - this.count + this.capacity) % this.capacity;
    for (let i = 0; i < this.count; i++) {
      const idx = (start + i) % this.capacity;
      items.push(this.buffer[idx]);
    }

    // Reset
    this.count = 0;
    this.head = 0;
    return items;
  }

  get size() {
    return this.count;
  }
}

// ── Channel state ──
// Map of channel -> { buffer, timer, resolve, timeout_ms, max_batch }

const channels = new Map();

function getChannel(channelId) {
  if (!channels.has(channelId)) {
    channels.set(channelId, {
      buffer: new RingBuffer(MAX_RING_SIZE),
      timer: null,
      pendingResolves: [],
      timeout_ms: DEFAULT_TIMEOUT_MS,
      max_batch: DEFAULT_MAX_BATCH,
    });
  }
  return channels.get(channelId);
}

function flushChannel(channelId) {
  const ch = channels.get(channelId);
  if (!ch) return { channel: channelId, messages: [], count: 0 };

  // Clear timer
  if (ch.timer) {
    clearTimeout(ch.timer);
    ch.timer = null;
  }

  // Drain the buffer
  const messages = ch.buffer.drain();

  // Resolve any pending promises
  const result = {
    channel: channelId,
    messages,
    count: messages.length,
    flushed_at: new Date().toISOString(),
  };

  for (const resolve of ch.pendingResolves) {
    resolve(result);
  }
  ch.pendingResolves = [];

  return result;
}

// ── Coalescing logic ──

function coalesceMessage(channelId, message, sender = null, timeoutMs = DEFAULT_TIMEOUT_MS, maxBatch = DEFAULT_MAX_BATCH) {
  const ch = getChannel(channelId);
  ch.timeout_ms = timeoutMs;
  ch.max_batch = maxBatch;

  // Add message to the ring buffer
  ch.buffer.push({
    content: message,
    sender: sender || null,
    received_at: new Date().toISOString(),
  });

  // If batch is full, flush immediately
  if (ch.buffer.size >= ch.max_batch) {
    return Promise.resolve(flushChannel(channelId));
  }

  // Otherwise, set/reset the coalescing timer
  return new Promise((resolve) => {
    ch.pendingResolves.push(resolve);

    // Reset the timer on each new message (sliding window)
    if (ch.timer) {
      clearTimeout(ch.timer);
    }

    ch.timer = setTimeout(() => {
      const result = flushChannel(channelId);
      // flushChannel already resolves pending promises, but if this
      // timer fires after all resolves were already called, that's ok
      resolve(result);
    }, ch.timeout_ms);
  });
}

// ── Stats ──

function getStats() {
  const stats = {};
  for (const [id, ch] of channels) {
    stats[id] = {
      buffered: ch.buffer.size,
      timeout_ms: ch.timeout_ms,
      max_batch: ch.max_batch,
      has_timer: ch.timer !== null,
      pending_resolves: ch.pendingResolves.length,
    };
  }
  return stats;
}

// ── OpenFang skill interface ──

function activate(ctx) {
  ctx?.log?.('info', `Message Coalescing activated: ${channels.size} channels active`);
}

const tools = {
  async coalesce_messages(params) {
    const {
      channel,
      message,
      timeout_ms = DEFAULT_TIMEOUT_MS,
      max_batch = DEFAULT_MAX_BATCH,
      sender = null,
    } = params;

    if (!channel) {
      return JSON.stringify({ error: 'channel is required' });
    }
    if (!message) {
      return JSON.stringify({ error: 'message is required' });
    }

    const clampedTimeout = Math.max(100, Math.min(30000, timeout_ms));
    const clampedBatch = Math.max(1, Math.min(MAX_RING_SIZE, max_batch));

    const result = await coalesceMessage(channel, message, sender, clampedTimeout, clampedBatch);

    return JSON.stringify({
      channel: result.channel,
      count: result.count,
      flushed_at: result.flushed_at,
      messages: result.messages,
    });
  },

  flush(params) {
    const { channel } = params;

    if (!channel) {
      return JSON.stringify({ error: 'channel is required' });
    }

    const result = flushChannel(channel);

    return JSON.stringify({
      channel: result.channel,
      count: result.count,
      flushed_at: result.flushed_at,
      messages: result.messages,
      stats: getStats(),
    });
  },
};

module.exports = { activate, tools };
