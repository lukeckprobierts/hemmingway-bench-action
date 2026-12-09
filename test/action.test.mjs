import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runAction, formatMarkdownSummary, percentile } from '../src/index.mjs';

function startMockSseServer() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      if (req.headers.authorization !== 'Bearer hwc_live_ci') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unauthorized' } }));
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      });

      const chunks = ['Event-driven ', 'architecture ', 'decouples ', 'producers ', 'and consumers.'];
      let i = 0;
      const sendNext = () => {
        if (i < chunks.length) {
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-bench',
              model: body.model,
              choices: [{ index: 0, delta: { content: chunks[i] } }],
            })}\n\n`
          );
          i += 1;
          setTimeout(sendNext, 8);
        } else {
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-bench',
              model: body.model,
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 12, completion_tokens: 20, total_tokens: 32 },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
        }
      };
      setTimeout(sendNext, 10);
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('percentile calculates p50 and p95 accurately', () => {
  assert.equal(percentile([10, 20, 30, 40], 50), 25);
  assert.equal(percentile([100], 95), 100);
});

test('runAction benchmarks mock SSE endpoint and writes GITHUB_STEP_SUMMARY and GITHUB_OUTPUT', async () => {
  const mock = await startMockSseServer();
  const dir = mkdtempSync(path.join(tmpdir(), 'hm-action-'));
  const summaryFile = path.join(dir, 'summary.md');
  const outputFile = path.join(dir, 'output.txt');

  try {
    const { report, markdown } = await runAction({
      env: {
        INPUT_BASE_URL: mock.baseUrl,
        INPUT_API_KEY: 'hwc_live_ci',
        INPUT_MODEL: 'qwen4-35b',
        INPUT_PROMPT: 'Explain queues.',
        INPUT_RUNS: '2',
        GITHUB_STEP_SUMMARY: summaryFile,
        GITHUB_OUTPUT: outputFile,
      },
    });

    assert.equal(report.succeeded, 2);
    assert.equal(report.failed, 0);
    assert.ok(report.ttftMs.p50 > 0);
    assert.ok(report.tps.p50 > 0);
    assert.match(markdown, /\| \*\*TTFT \(ms\)\*\* \|/);
    assert.match(markdown, /\| \*\*Throughput \(tok\/s\)\*\* \|/);

    const writtenSummary = readFileSync(summaryFile, 'utf8');
    assert.match(writtenSummary, /Hemmingway LLM Benchmark \(`qwen4-35b`\)/);

    const writtenOutputs = readFileSync(outputFile, 'utf8');
    assert.match(writtenOutputs, /^ttft-p50-ms=/m);
    assert.match(writtenOutputs, /^tps-p50=/m);
    assert.match(writtenOutputs, /^json-report=/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await mock.close();
  }
});

test('formatMarkdownSummary renders expected Markdown table columns', () => {
  const md = formatMarkdownSummary({
    baseUrl: 'https://cloud.hemmingway.io/v1',
    model: 'qwen4-35b',
    runs: 3,
    succeeded: 3,
    ttftMs: { min: 40, p50: 45, p95: 55, max: 60, mean: 48 },
    tps: { min: 1400, p50: 1500, p95: 1550, max: 1580, mean: 1495 },
    totalMs: { min: 180, p50: 200, p95: 240, max: 250, mean: 210 },
  });
  assert.match(md, /1500/);
  assert.match(md, /3\/3 succeeded/);
});
