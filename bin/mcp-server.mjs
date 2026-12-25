#!/usr/bin/env node
// Universal stdio MCP server for font-subset (dsh-font-subset).
// font_coverage works zero-dependency; font_subset lazily imports subset-font when invoked.

import { runCoverage, runSubset } from '../lib/subset.js'

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const SERVER_INFO = { name: 'font-subset', version: '1.1.0' }
const MAX_FRAME_BYTES = 8 * 1024 * 1024

const TOOL_LIST = [
  {
    name: 'font_subset',
    description: 'Subset a font down to the characters actually used and report size savings plus missing glyphs (requires subset-font installed).',
    inputSchema: {
      type: 'object',
      properties: {
        font: { type: 'string', description: 'Path to source font (.ttf/.otf/.woff/.woff2).' },
        text: { type: 'string', description: 'Literal characters to keep.' },
        textFile: { type: 'string', description: 'Path to text file to harvest characters from.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Files or directories to harvest characters from.' },
        formats: { type: 'array', items: { type: 'string' }, description: 'Output formats: woff2, woff, ttf.' },
        outDir: { type: 'string', description: 'Output directory (defaults to ./font-subsets).' },
        dryRun: { type: 'boolean', description: 'Report without writing files.' },
      },
      required: ['font'],
    },
  },
  {
    name: 'font_coverage',
    description: 'Check which characters are missing from a .ttf/.otf font by reading its cmap table directly (zero dependencies, read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        font: { type: 'string', description: 'Path to .ttf or .otf font.' },
        text: { type: 'string', description: 'Characters to check.' },
        textFile: { type: 'string', description: 'Path to text file.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Files or directories to harvest characters from.' },
      },
      required: ['font'],
    },
  },
]

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null
  if (method === 'initialize') {
    const pv = PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0]
    return { jsonrpc: '2.0', id, result: { protocolVersion: pv, capabilities: { tools: {} }, serverInfo: SERVER_INFO } }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOL_LIST } }
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    if (name === 'font_coverage') {
      const text = runCoverage(args)
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: text.startsWith('ERROR:') } }
    }
    if (name === 'font_subset') {
      const text = await runSubset(args, {})
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: text.startsWith('ERROR:') } }
    }
    return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${String(name ?? '')}` } }
  }
  if (id === undefined) return null
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${String(method ?? '')}` } }
}

function writeFrame(obj, mode) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8')
  if (mode === 'content-length') {
    process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`)
    process.stdout.write(payload)
  } else {
    process.stdout.write(payload)
    process.stdout.write('\n')
  }
}

let buf = Buffer.alloc(0)
let mode = null
let queue = Promise.resolve()
const enqueue = (raw, m) => {
  queue = queue.then(async () => {
    let msg
    try { msg = JSON.parse(raw) } catch { writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, m); return }
    const resp = await handle(msg)
    if (resp) writeFrame(resp, m)
  }).catch(() => {})
}
function drain() {
  while (buf.length > 0) {
    if (buf.length > MAX_FRAME_BYTES) { buf = Buffer.alloc(0); return }
    if (/^Content-Length:/i.test(buf.subarray(0, Math.min(32, buf.length)).toString('ascii'))) {
      const sep = buf.indexOf('\r\n\r\n')
      const lf = sep < 0 ? buf.indexOf('\n\n') : -1
      const end = sep >= 0 ? sep : lf
      const dl = sep >= 0 ? 4 : 2
      if (end < 0) return
      const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, end).toString('ascii'))
      if (!m) { buf = buf.subarray(end + dl); continue }
      const len = Number(m[1])
      if (buf.length < end + dl + len) return
      const body = buf.subarray(end + dl, end + dl + len).toString('utf8')
      buf = buf.subarray(end + dl + len)
      mode = 'content-length'
      enqueue(body, mode)
      continue
    }
    const nl = buf.indexOf('\n')
    if (nl < 0) return
    const line = buf.subarray(0, nl).toString('utf8').trim()
    buf = buf.subarray(nl + 1)
    if (!line) continue
    mode = mode ?? 'ndjson'
    enqueue(line, mode)
  }
}
process.stdin.on('data', (c) => { buf = Buffer.concat([buf, c]); drain() })
process.stdin.on('end', () => { const rest = buf.toString('utf8').trim(); if (rest && !/^Content-Length:/i.test(rest)) enqueue(rest, mode ?? 'ndjson') })
