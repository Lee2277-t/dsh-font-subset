import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const mcpScript = path.join(repoRoot, 'bin', 'mcp-server.mjs')

const created = []
function makeTinyFont() {
  // Minimal SFNT with a single format-4 cmap covering 'A' (0x41)..'C' (0x43)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'font-subset-mcp-'))
  created.push(dir)
  const sub = Buffer.alloc(14 + 2 * 4 + 2 + 2 * 4)
  sub.writeUInt16BE(4, 0) // format 4
  sub.writeUInt16BE(sub.length, 2)
  sub.writeUInt16BE(4, 6) // segCountX2 = 2 * 2
  const endBase = 14
  sub.writeUInt16BE(0x0043, endBase)
  sub.writeUInt16BE(0xffff, endBase + 2)
  const startBase = endBase + 4 + 2
  sub.writeUInt16BE(0x0041, startBase)
  sub.writeUInt16BE(0xffff, startBase + 2)
  const cmap = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x01, 0x00, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x0c]), sub])
  const header = Buffer.alloc(12 + 16)
  header.writeUInt32BE(0x00010000, 0)
  header.writeUInt16BE(1, 4)
  header.write('cmap', 12, 'latin1')
  header.writeUInt32BE(header.length, 20)
  header.writeUInt32BE(cmap.length, 24)
  const fontPath = path.join(dir, 'tiny.ttf')
  fs.writeFileSync(fontPath, Buffer.concat([header, cmap]))
  return fontPath
}
process.on('exit', () => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true })
})

function sendNdjson(messages) {
  const input = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
  const res = spawnSync(process.execPath, [mcpScript], { input, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  return res.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body])
}

function parseFramed(buf) {
  const out = []
  let off = 0
  while (off < buf.length) {
    const sep = buf.indexOf('\r\n\r\n', off)
    if (sep < 0) break
    const header = buf.subarray(off, sep).toString('ascii')
    const len = Number(/Content-Length:\s*(\d+)/i.exec(header)[1])
    out.push(JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString('utf8')))
    off = sep + 4 + len
  }
  return out
}

describe('universal stdio MCP server (bin/mcp-server.mjs)', () => {
  test('NDJSON: initialize, tools/list, font_coverage detects missing glyph, unknown tool', () => {
    const fontPath = makeTinyFont()
    const replies = sendNdjson([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'font_coverage', arguments: { font: fontPath, text: 'ABZ' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'font_coverage', arguments: { font: fontPath, text: 'ABC' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    ])
    assert.equal(replies.length, 5)
    assert.equal(replies[0].result.serverInfo.name, 'font-subset')
    assert.deepEqual(replies[1].result.tools.map((t) => t.name).sort(), ['font_coverage', 'font_subset'])
    assert.match(replies[2].result.content[0].text, /缺 1 个/)
    assert.match(replies[2].result.content[0].text, /Z/)
    assert.match(replies[3].result.content[0].text, /全部覆盖/)
    assert.equal(replies[4].error.code, -32602)
  })

  test('Content-Length framing works identically', () => {
    const input = Buffer.concat([
      frame({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      frame({ jsonrpc: '2.0', id: 11, method: 'ping' }),
    ])
    const res = spawnSync(process.execPath, [mcpScript], { input })
    assert.equal(res.status, 0)
    const replies = parseFramed(res.stdout)
    assert.equal(replies.length, 2)
    assert.equal(replies[0].id, 10)
    assert.equal(replies[0].result.protocolVersion, '2024-11-05')
    assert.equal(replies[1].id, 11)
  })
})
