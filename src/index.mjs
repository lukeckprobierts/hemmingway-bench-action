import { appendFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BASE_URL = 'https://cloud.hemmingway.io/v1';
export const DEFAULT_MODEL = 'qwen4-35b';
export const DEFAULT_PROMPT = 'Write a concise 120-word overview of event-driven architecture.';

export function isHemmingwayHost(baseUrl) {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'hemmingway.io' || host.endsWith('.hemmingway.io');
  } catch {
    return false;
  }
}

export async function parseSseStream(stream, onEvent) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flush = (final = false) => {
    const lines = buffer.split(/\r?\n/);
    buffer = final ? '' : lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        onEvent(JSON.parse(payload));
      } catch {
        // ignore keepalive / partial non-JSON lines
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      flush(true);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    flush(false);
  }
}

export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] * (1 - (rank - low)) + sorted[high] * (rank - low);
}

const round2 = (n) => Math.round(n * 100) / 100;

function summarize(values) {
  if (!values.length) return { min: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    min: round2(Math.min(...values)),
    p50: round2(percentile(values, 50)),
    p95: round2(percentile(values, 95)),
    max: round2(Math.max(...values)),
    mean: round2(sum / values.length),
  };
}

export async function runSingleRequest({
  baseUrl = DEFAULT_BASE_URL,
  apiKey = '',
  model = DEFAULT_MODEL,
  prompt = DEFAULT_PROMPT,
  maxTokens = 256,
  timeoutMs = 60000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();

  let firstTokenAt = null;
  let completionTokens = 0;
  let chunkCount = 0;
  let outputChars = 0;

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: maxTokens,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        error: errBody || `HTTP ${res.status}`,
      };
    }

    await parseSseStream(res.body, (evt) => {
      const delta = evt?.choices?.[0]?.delta;
      const text = (delta?.content || '') + (delta?.reasoning_content || '');
      if (text) {
        if (firstTokenAt === null) firstTokenAt = performance.now();
        chunkCount += 1;
        outputChars += text.length;
      }
      if (evt?.usage?.completion_tokens != null) {
        completionTokens = Number(evt.usage.completion_tokens) || completionTokens;
      }
    });

    const endedAt = performance.now();
    const totalMs = Math.max(0.01, endedAt - startedAt);
    const ttftMs = firstTokenAt === null ? totalMs : Math.max(0.01, firstTokenAt - startedAt);
    const genMs = firstTokenAt === null ? totalMs : Math.max(1, endedAt - firstTokenAt);
    const tokens = completionTokens || Math.max(chunkCount, Math.round(outputChars / 4));
    const tps = (tokens / genMs) * 1000;

    return {
      ok: true,
      status: res.status,
      ttftMs: round2(ttftMs),
      totalMs: round2(totalMs),
      tokens,
      tps: round2(tps),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runBenchmark({
  baseUrl = DEFAULT_BASE_URL,
  apiKey = '',
  model = DEFAULT_MODEL,
  prompt = DEFAULT_PROMPT,
  runs = 3,
  maxTokens = 256,
  fetchImpl = globalThis.fetch,
} = {}) {
  const totalRuns = Math.max(1, Number(runs) || 1);
  const samples = [];
  for (let i = 0; i < totalRuns; i += 1) {
    samples.push(
      await runSingleRequest({ baseUrl, apiKey, model, prompt, maxTokens, fetchImpl })
    );
  }

  const okSamples = samples.filter((s) => s.ok);
  const failed = samples.filter((s) => !s.ok);

  return {
    baseUrl,
    model,
    runs: totalRuns,
    succeeded: okSamples.length,
    failed: failed.length,
    errors: failed.map((f) => f.error),
    ttftMs: summarize(okSamples.map((s) => s.ttftMs)),
    totalMs: summarize(okSamples.map((s) => s.totalMs)),
    tps: summarize(okSamples.map((s) => s.tps)),
    samples,
  };
}

export function formatMarkdownSummary(report) {
  return [
    `### Hemmingway LLM Benchmark (\`${report.model}\`)`,
    '',
    `- **Endpoint**: \`${report.baseUrl}\``,
    `- **Runs**: ${report.succeeded}/${report.runs} succeeded`,
    '',
    '| Metric | min | p50 | p95 | max | mean |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    `| **TTFT (ms)** | ${report.ttftMs.min} | ${report.ttftMs.p50} | ${report.ttftMs.p95} | ${report.ttftMs.max} | ${report.ttftMs.mean} |`,
    `| **Throughput (tok/s)** | ${report.tps.min} | ${report.tps.p50} | ${report.tps.p95} | ${report.tps.max} | ${report.tps.mean} |`,
    `| **Total latency (ms)** | ${report.totalMs.min} | ${report.totalMs.p50} | ${report.totalMs.p95} | ${report.totalMs.max} | ${report.totalMs.mean} |`,
    '',
  ].join('\n');
}

function getInput(env, name, fallback = '') {
  const key = `INPUT_${name.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}`;
  const val = env[key];
  return val !== undefined && val !== '' ? val : fallback;
}

function writeOutput(filePath, key, value) {
  if (!filePath) return;
  const text = String(value);
  if (text.includes('\n')) {
    const delimiter = `HEMMINGWAY_EOF_${Date.now()}`;
    appendFileSync(filePath, `${key}<<${delimiter}\n${text}\n${delimiter}\n`, 'utf8');
  } else {
    appendFileSync(filePath, `${key}=${text}\n`, 'utf8');
  }
}

export async function runAction({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const baseUrl = getInput(env, 'base-url', DEFAULT_BASE_URL);
  const explicitApiKey = getInput(env, 'api-key', '');
  const apiKey = explicitApiKey || (isHemmingwayHost(baseUrl) ? env.HEMMINGWAY_API_KEY || '' : '');
  const model = getInput(env, 'model', DEFAULT_MODEL);
  const prompt = getInput(env, 'prompt', DEFAULT_PROMPT);
  const runs = Math.max(1, Number.parseInt(getInput(env, 'runs', '3'), 10) || 3);
  const maxTokens = Math.max(1, Number.parseInt(getInput(env, 'max-tokens', '256'), 10) || 256);

  if (!apiKey) {
    throw new Error(
      isHemmingwayHost(baseUrl)
        ? 'Missing required input "api-key" (or HEMMINGWAY_API_KEY env var for hemmingway.io endpoints).'
        : 'Missing required input "api-key" for non-Hemmingway base-url (env fallbacks are host-scoped).'
    );
  }

  const report = await runBenchmark({ baseUrl, apiKey, model, prompt, runs, maxTokens, fetchImpl });
  const markdown = formatMarkdownSummary(report);

  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`, 'utf8');
  }

  if (env.GITHUB_OUTPUT) {
    writeOutput(env.GITHUB_OUTPUT, 'ttft-p50-ms', report.ttftMs.p50);
    writeOutput(env.GITHUB_OUTPUT, 'ttft-p95-ms', report.ttftMs.p95);
    writeOutput(env.GITHUB_OUTPUT, 'tps-p50', report.tps.p50);
    writeOutput(env.GITHUB_OUTPUT, 'tps-p95', report.tps.p95);
    writeOutput(env.GITHUB_OUTPUT, 'total-p50-ms', report.totalMs.p50);
    writeOutput(env.GITHUB_OUTPUT, 'summary-markdown', markdown);
    writeOutput(env.GITHUB_OUTPUT, 'json-report', JSON.stringify(report));
  }

  if (report.succeeded === 0) {
    throw new Error(`All ${report.runs} benchmark runs failed: ${report.errors.join('; ')}`);
  }

  return { report, markdown };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runAction()
    .then(({ markdown }) => {
      process.stdout.write(`${markdown}\n`);
    })
    .catch((err) => {
      process.stderr.write(`::error::${err?.message || String(err)}\n`);
      process.exit(1);
    });
}
