# Hemmingway LLM Benchmark Action

[![Qwen4 35B Speed](https://cloud.hemmingway.io/benchmarks/badges/qwen4-35b-speed.svg)](https://cloud.hemmingway.io/benchmarks/)
[![Zero Data Retention](https://cloud.hemmingway.io/benchmarks/badges/cloud-zdr.svg)](https://cloud.hemmingway.io/)

Benchmark **Time To First Token (TTFT)**, **tokens/sec (tok/s)**, and **end-to-end streaming latency** (min / p50 / p95 / max / mean) for any OpenAI-compatible inference endpoint directly in GitHub Actions, and publish a clean Markdown table to your **GitHub Actions Job Summary**.

Works out of the box with:
- **Hemmingway Cloud** (`https://cloud.hemmingway.io/v1`, `qwen4-35b` at 1,500 tok/s, 1M ctx)
- **Hemmingway Writing** (`https://hemmingway.io/v1`, `hemmingway-1.5`, `hemmingway-1`, `hemmingway-script`)
- Any OpenAI-compatible endpoint (OpenRouter, Groq, Fireworks, Together, vLLM, Ollama, etc.)

---

## Quick Start

```yaml
name: LLM Latency Check

on:
  workflow_dispatch:
  schedule:
    - cron: "0 12 * * *"

jobs:
  benchmark:
    runs-on: ubuntu-latest
    steps:
      - name: Benchmark Hemmingway Cloud (qwen4-35b)
        uses: lukeckprobierts/hemmingway-bench-action@v1.0.1
        with:
          base-url: https://cloud.hemmingway.io/v1
          api-key: ${{ secrets.HEMMINGWAY_API_KEY }}
          model: qwen4-35b
          runs: "3"
```

---

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `base-url` | No | `https://cloud.hemmingway.io/v1` | OpenAI-compatible base URL |
| `api-key` | Yes | — | Bearer API key (`${{ secrets.HEMMINGWAY_API_KEY }}`) |
| `model` | No | `qwen4-35b` | Model ID to benchmark |
| `prompt` | No | `Write a concise 120-word overview of event-driven architecture.` | Prompt for streaming runs |
| `runs` | No | `3` | Number of measured streaming runs |
| `max-tokens` | No | `256` | Max completion tokens per run |

---

## Outputs

| Output | Description |
| --- | --- |
| `ttft-p50-ms` | Median Time To First Token (ms) |
| `ttft-p95-ms` | p95 Time To First Token (ms) |
| `tps-p50` | Median generation throughput (tokens/sec) |
| `tps-p95` | p95 generation throughput (tokens/sec) |
| `total-p50-ms` | Median total request latency (ms) |
| `summary-markdown` | Markdown summary table |
| `json-report` | Full JSON benchmark report |

---

## Example Job Summary Output

### Hemmingway LLM Benchmark (`qwen4-35b`)

- **Endpoint**: `https://cloud.hemmingway.io/v1`
- **Runs**: 3/3 succeeded

| Metric | min | p50 | p95 | max | mean |
| --- | ---: | ---: | ---: | ---: | ---: |
| **TTFT (ms)** | 42.1 | 45.8 | 51.2 | 52.0 | 46.6 |
| **Throughput (tok/s)** | 1460.2 | 1502.4 | 1534.0 | 1541.1 | 1501.2 |
| **Total latency (ms)** | 184.0 | 196.2 | 212.5 | 214.8 | 198.3 |

---

## Development & Tests

```bash
npm test
```

## License

MIT — see [LICENSE](./LICENSE).
