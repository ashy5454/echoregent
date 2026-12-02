import { describe, expect, it } from 'vitest'
import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import * as sdk from '../../packages/core/src/index.js'
import { isLogLine } from '../../packages/core/src/compression.js'

const tokens = (text: string) => encode(text, { disallowedSpecial: new Set() }).length
const lines = (count: number, make: (i: number) => string) => Array.from({ length: count }, (_, i) => make(i)).join('\n')

// Shapes copied from real tool runs (paths and values made generic).
const fixtures: Record<string, string> = {
  'tsc errors': lines(60, i => i % 2
    ? `src/proxy.ts(${i + 10},42): error TS2551: Property 'toFixed' does not exist on type 'string'. Did you mean 'fixed'?`
    : `src/proxy.ts(${i + 10},14): error TS2322: Type 'string' is not assignable to type 'number'.`),
  'npm deprecation warnings': lines(40, () => 'npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory. Do not use it.'),
  'vitest run': lines(50, i => i % 5 === 0
    ? ` ✓ audit/tests/suite-${i}.test.ts (${i + 3} tests) ${i * 7}ms`
    : '[CTS] Relevance scorer unavailable — rule-based fallback active: A dynamic import callback was not specified.'),
  'pytest -v': lines(60, i => `tests/test_sample.py::test_square[${i}] PASSED                                    [ ${String(10 + Math.floor(i / 2)).padStart(2)}%]`),
  'eslint stylish': lines(40, i => `  ${i + 3}:5  error  Unexpected any. Specify a different type  @typescript-eslint/no-explicit-any`),
  'rustc / gcc': lines(40, i => `src/main.rs:${i + 4}:9: warning: unused variable: \`x${i}\``),
  'go test': lines(40, i => `--- PASS: TestParse/case_${i} (0.00s)`),
  'node stack frames': lines(40, i => `    at processTicksAndRejections (node:internal/process/task_queues:${95 + (i % 3)}:5)`),
  'docker buildkit': lines(40, i => `#7 ${(i * 0.137).toFixed(3)} npm warn deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported`),
}

describe('lossless compaction of real coding-tool output', () => {
  it.each(Object.entries(fixtures))('%s: byte-exact round trip and fewer tokens', (_name, output) => {
    const result = new sdk.EchoRegent().compressText(output)
    expect(result.changed).toBe(true)
    expect(sdk.decompressText(result.text) === output).toBe(true)
    expect(tokens(result.text)).toBeLessThan(tokens(output) * 0.8)
  })

  it('recognises the line shapes real tools print', () => {
    for (const line of [
      'npm warn deprecated request@2.88.2: request has been deprecated',
      'npm ERR! code ERESOLVE',
      'pnpm WARN deprecated rimraf@3.0.2',
      "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      'C:/Users/dev/My Project/src/a.ts(3,7): error TS2322: Type mismatch',
      'src/main.c:12:5: warning: unused variable',
      'error[E0308]: mismatched types',
      'warning: unused import: `std::io`',
      '  12:5  error  Unexpected any  @typescript-eslint/no-explicit-any',
      ' ✓ tests/a.test.ts (3 tests) 4ms',
      ' × tests/b.test.ts > parses input',
      'ok 3 - parses input',
      'not ok 4 - rejects input',
      '--- FAIL: TestParse (0.00s)',
      'tests/test_a.py::test_x[3] PASSED   [ 12%]',
      '[vite] hmr update /src/App.tsx',
      '    at Object.<anonymous> (/app/index.js:10:15)',
      '  File "/app/main.py", line 3, in <module>',
      '#7 [2/5] RUN npm ci',
      '2026-11-30T10:00:00Z INFO server started',
    ]) expect(isLogLine(line), line).toBe(true)
  })

  it('does not treat ordinary prose, code or markdown as tool output', () => {
    for (const line of [
      'Please fix the failing test in the parser.',
      'Note that the cache is cleared on restart.',
      'const total = items.reduce((a, b) => a + b, 0)',
      '- [ ] write the release notes',
      'See [the docs](https://example.com) for details.',
      'Error handling is described in the next section.',
    ]) expect(isLogLine(line), line).toBe(false)
  })

  it('leaves unique prose unchanged', () => {
    const prose = lines(30, i => `Paragraph ${i}: the reviewer asked for clearer naming in module ${String.fromCharCode(65 + (i % 26))} and a shorter introduction.`)
    const result = new sdk.EchoRegent().compressText(prose)
    expect(sdk.decompressText(result.text) === prose).toBe(true)
    expect(tokens(result.text)).toBeLessThanOrEqual(tokens(prose))
  })

  it('compacts a Claude Code tool_result through the proxy path and restores it exactly', () => {
    const output = fixtures['tsc errors']
    const body = {
      model: 'claude', max_tokens: 1024,
      messages: [
        { role: 'user', content: 'Run the type checker.' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'npx tsc --noEmit' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: output }] },
      ],
    }
    const result = new sdk.EchoRegent().process(body, 'chat-completions', { project: 'p', session: 's' })
    expect(result.changed).toBe(true)
    const sent = (result.request as any).messages[2].content[0].content as string
    expect(tokens(sent)).toBeLessThan(tokens(output) * 0.5)
    expect(sdk.decompressText(sent) === output).toBe(true)
  })
})
