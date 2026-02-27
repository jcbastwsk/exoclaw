/**
 * ExoClaw Art Generator — Local SDXL-Turbo image generation on Apple Silicon.
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PYTHON_BIN = process.env.SDXL_PYTHON || '/tmp/sd-env/bin/python3';
const GENERATE_SCRIPT = process.env.SDXL_SCRIPT || path.join(__dirname, 'generate_image.py');
const ART_DIR = process.env.ART_DIR || path.join(__dirname, 'output');

let generating = false;
const queue = [];
let totalGenerated = 0;
const gallery = [];

try { fs.mkdirSync(ART_DIR, { recursive: true }); } catch {}

function _generate(job) {
  return new Promise((resolve) => {
    const id = `art_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const filename = `${id}.png`;
    const outputPath = path.join(ART_DIR, filename);

    let fullPrompt = job.prompt;
    if (job.style) fullPrompt += `, ${job.style}`;

    const args = [
      GENERATE_SCRIPT,
      '--prompt', fullPrompt,
      '--output', outputPath,
      '--width', String(job.width || 512),
      '--height', String(job.height || 512),
      '--steps', '4',
    ];
    if (job.seed) args.push('--seed', String(job.seed));

    const startTime = Date.now();
    const proc = spawn(PYTHON_BIN, args, {
      env: { ...process.env, TOKENIZERS_PARALLELISM: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
    });

    let stderr = '';
    proc.stderr.on('data', d => stderr += d);

    proc.on('close', (code) => {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      if (code === 0 && fs.existsSync(outputPath)) {
        totalGenerated++;
        const entry = {
          id, filename, prompt: job.prompt, fullPrompt, title: job.title || job.prompt.slice(0, 50),
          style: job.style, width: job.width || 512, height: job.height || 512,
          url: `/art/${filename}`, created: new Date().toISOString(), elapsed: parseFloat(elapsed),
        };
        gallery.push(entry);
        if (gallery.length > 200) gallery.splice(0, gallery.length - 200);
        resolve(entry);
      } else {
        resolve({ error: stderr.slice(-300) || `exit code ${code}` });
      }
    });

    proc.on('error', (err) => resolve({ error: err.message }));
  });
}

function processQueue() {
  if (generating || queue.length === 0) return;
  generating = true;
  const job = queue.shift();
  _generate(job).then(result => {
    if (job._resolve) job._resolve(result);
  }).finally(() => {
    generating = false;
    if (queue.length > 0) setTimeout(processQueue, 1000);
  });
}

function activate(ctx) {
  const available = fs.existsSync(PYTHON_BIN);
  ctx.log?.('info', `Art Generator: SDXL ${available ? 'available' : 'not found at ' + PYTHON_BIN}`);
}

const tools = {
  async generate_image({ prompt, title, style, width, height, seed }) {
    return new Promise((resolve) => {
      queue.push({ prompt, title, style, width, height, seed, _resolve: resolve });
      processQueue();
    });
  },

  async list_art({ limit } = {}) {
    return gallery.slice(-(limit || 50)).reverse();
  },
};

module.exports = { activate, tools };
