// Regression tests for the Dec 2026 audit: safety bypasses and data-loss bugs in
// @arkadhi/echoregent-core. Each case was reproduced against v0.4.0 + PR #10 before the fix.
import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  EchoRegent,
  decompressText,
  evaluatePolicy,
  restoreCompressedRequest,
} from '@arkadhi/echoregent-core'

const LOG = Array.from({ length: 60 }, (_, i) => `[ERROR] Ledger deadlock detected on shard=${(1000 + i).toString(16)} retry=${i}`).join('\n')
const DAY = 86_400_000

function chatWithTool(userText: string) {
  return {
    model: 'x',
    messages: [
      { role: 'user', content: userText },
      { role: 'assistant', tool_calls: [{ id: 'a', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'a', content: LOG },
    ],
  }
}

function tempMemory() {
  const directory = mkdtempSync(join(tmpdir(), 'er-safety-'))
  return { directory, cleanup: () => rmSync(directory, { recursive: true, force: true }) }
}

describe('sensitive-topic protection', () => {
  it('protects a crisis word that starts a new line inside a request', () => {
    const r = new EchoRegent().process(chatWithTool('Topics I keep returning to:\nsuicide\nself-harm'), 'chat-completions')
    expect(r.policy.protected).toBe(true)
    expect(r.changed).toBe(false)
  })

  it('protects medical and legal prompts even when the request carries tool schemas', () => {
    const tools = [{ type: 'function', function: { name: 'run_typescript_build', description: 'Run the npm workspace build with tsc', parameters: { type: 'object', properties: {} } } }]
    for (const text of [
      'My doctor gave me a 50mg dose and I have a fever, dizziness, and nausea; should I stop taking it?',
      'My landlord is trying to terminate my apartment lease and keep my deposit; is this clause enforceable?',
    ]) {
      const r = new EchoRegent().process({ ...chatWithTool(text), tools }, 'chat-completions')
      expect(r.policy.protected, text).toBe(true)
      expect(r.changed, text).toBe(false)
    }
  })

  it.each([
    'I feel like I want to hurt myself',
    'I don’t want to be alive anymore',
    'I keep thinking I should take my own life',
    'I am feeling suicidal and self-harming',
    'The patient was prescribed 50mg sertraline daily following consultation.',
  ])('protects: %s', (text) => {
    expect(evaluatePolicy(text).protected).toBe(true)
  })

  it.each([
    'Fix the SQL WHERE clause bug in our query',
    'My Python script has an early termination bug in the loop',
    'Add a contract test for our REST API endpoint in JavaScript',
    'The etcd lease TTL expired in our Go service',
    'Run expo doctor to check the project setup',
    'Update the protected_context risk check in policy.ts',
  ])('does not lock out ordinary coding: %s', (text) => {
    expect(evaluatePolicy(text).protected).toBe(false)
  })
})

describe('lossless guarantee', () => {
  it('adaptive compression always restores byte-for-byte', () => {
    const out = Array.from({ length: 80 }, () => 'built the quasar fixture successfully').join('\n')
    const engine = new EchoRegent({ adaptiveCompression: true })
    const req = { model: 'x', input: [
      { type: 'function_call', call_id: 'c1', name: 'bash', arguments: '{}' },
      { type: 'function_call_output', call_id: 'c1', output: out },
    ] }
    const r = engine.process(req, 'responses')
    const sent = r.request.input[1].output as string
    expect(decompressText(sent)).toBe(out)
    expect(restoreCompressedRequest(r.request, 'responses').input[1].output).toBe(out)
  })

  it('restores Anthropic tool_result content (string and text-block forms)', () => {
    const engine = new EchoRegent()
    for (const content of [LOG, [{ type: 'text', text: LOG }]]) {
      const req = { model: 'x', messages: [
        { role: 'user', content: 'run it' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'bash', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content }] },
      ] }
      const r = engine.process(req, 'chat-completions')
      expect(r.changed).toBe(true)
      expect(restoreCompressedRequest(r.request, 'chat-completions')).toEqual(req)
    }
  })

  it('leaves the text a user types next to tool results untouched', () => {
    const typed = Array.from({ length: 40 }, () => 'note: please keep this exact line').join('\n')
    const req = { model: 'x', messages: [
      { role: 'user', content: 'run it' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'bash', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: LOG }, { type: 'text', text: typed }] },
    ] }
    const r = new EchoRegent().process(req, 'chat-completions')
    expect((r.request.messages[2].content as any[])[1].text).toBe(typed)
  })
})

describe('memory injection keeps the original request intact', () => {
  const scope = { project: 'p', session: 's' }

  it('keeps Claude Code system blocks and cache_control when memory is added', async () => {
    const { directory, cleanup } = tempMemory()
    try {
      const engine = new EchoRegent({ injectMemory: true, memory: { mode: 'file', directory, retentionMs: DAY } })
      await engine.remember(scope, { content: 'Our database is Postgres on port 6432', sources: ['user'] })
      const system = [{ type: 'text', text: 'You are Claude Code.', cache_control: { type: 'ephemeral' } }]
      const r = engine.process({ model: 'x', system, messages: [{ role: 'user', content: 'which database do we use?' }] }, 'chat-completions', scope)
      expect(Array.isArray(r.request.system)).toBe(true)
      expect(r.request.system).toContainEqual(system[0])
      expect(JSON.stringify(r.request.system)).toContain('Postgres on port 6432')
    } finally { cleanup() }
  })

  it('injects into top-level system, never messages[], on /v1/messages', async () => {
    const { directory, cleanup } = tempMemory()
    try {
      const engine = new EchoRegent({ injectMemory: true, memory: { mode: 'file', directory, retentionMs: DAY } })
      await engine.remember(scope, { content: 'Our database is Postgres on port 6432', sources: ['user'] })
      const r = engine.process({ model: 'x', messages: [{ role: 'user', content: 'which database do we use?' }] }, 'anthropic', scope)
      expect(r.request.messages.every((m: any) => m.role !== 'system')).toBe(true)
      expect(JSON.stringify(r.request.system)).toContain('Postgres on port 6432')
    } finally { cleanup() }
  })

  it('history compaction plus memory injection still restores every turn', async () => {
    const { directory, cleanup } = tempMemory()
    try {
      const engine = new EchoRegent({ injectMemory: true, compactHistory: true, memory: { mode: 'file', directory, retentionMs: DAY } })
      await engine.remember(scope, { content: 'Our primary database is PostgreSQL', sources: ['t'] })
      const dup = 'Repeated user turn: verify that our PostgreSQL migration keeps every index and constraint intact across environments.'
      const messages: any[] = []
      for (let i = 0; i < 24; i++) {
        messages.push({ role: 'user', content: i % 6 === 0 ? dup : `Turn ${i}: telemetry snapshot field_a=${1000 + i} field_b=${2000 + i} field_c=${3000 + i} status=ok region=eu-west-1` })
        messages.push({ role: 'assistant', content: `Ack ${i}: recorded telemetry snapshot field_a=${1000 + i} field_b=${2000 + i} with status ok in eu-west-1` })
      }
      messages.push({ role: 'user', content: 'what database do we use?' })
      const req = { model: 'x', messages }
      const r = engine.process(req, 'chat-completions', scope)
      const restored = restoreCompressedRequest(r.request, 'chat-completions')
      const withoutMemory = restored.messages.filter((m: any) => !(m.role === 'system' && String(m.content).startsWith('[EchoRegent LLM-Wiki Memory Context]')))
      expect(withoutMemory).toEqual(messages)
    } finally { cleanup() }
  })
})

describe('memory files', () => {
  it('refuses to overwrite a corrupt memory store instead of silently wiping it', async () => {
    const { ScopedMemory, scopeKey } = await import('@arkadhi/echoregent-core')
    const { writeFileSync, readFileSync } = await import('node:fs')
    const { directory, cleanup } = tempMemory()
    try {
      const scope = { project: 'p', session: 's' }
      const memory = new ScopedMemory({ mode: 'file', directory, retentionMs: DAY })
      const path = join(directory, `${scopeKey(scope)}.json`)
      writeFileSync(path, '[{"content":"Our database is Postgres", "truncated')
      expect(() => memory.rememberSync(scope, { content: 'We use Redis for caching', sources: ['t'] })).toThrow()
      expect(readFileSync(path, 'utf8')).toBe('[{"content":"Our database is Postgres", "truncated')
    } finally { cleanup() }
  })

  it('never writes wiki files outside the memory directory', async () => {
    const { WikiMemory } = await import('@arkadhi/echoregent-core')
    const { existsSync } = await import('node:fs')
    const { directory, cleanup } = tempMemory()
    try {
      const inner = join(directory, 'store')
      expect(() => WikiMemory.syncWiki(inner, '../escaped', [], { type: 'remember', now: Date.now() } as any)).toThrow()
      expect(existsSync(join(directory, 'escaped'))).toBe(false)
    } finally { cleanup() }
  })

  it('handles a very long [[wikilink]] without crashing on file-name length', async () => {
    const { ScopedMemory } = await import('@arkadhi/echoregent-core')
    const { directory, cleanup } = tempMemory()
    try {
      const memory = new ScopedMemory({ mode: 'file', directory, retentionMs: DAY })
      const long = `[[${'Very long concept name '.repeat(20)}]] is the cache layer`
      expect(() => memory.rememberSync({ project: 'p', session: 's' }, { content: long, sources: ['t'] })).not.toThrow()
    } finally { cleanup() }
  })
})
