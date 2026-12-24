// End-to-end tests for dsh-font-subset.
//
// The plugin is a host plugin: apply(ctx) registers tool definitions, and the
// tools are plain async functions that return report strings. Nothing here runs
// inside the host, so every test boots a real Node process, imports the real
// entry file, hands apply() a fake ctx that records what it registers, and then
// calls the registered execute() functions with real arguments.
//
// Assertions stay away from report prose. What is asserted is behaviour and
// data: which tools/inputs exist, whether a call answers or throws, which
// characters a coverage report names, which bytes land on disk, and which files
// a source tree walk reads.

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = path.resolve(HERE, '..')
const ENTRY = path.join(PLUGIN_DIR, 'index.js')

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-font-subset-e2e-'))
const HARNESS = path.join(ROOT, 'harness.mjs')

// The child harness: imports the entry, builds a recording ctx, applies the
// plugin, then runs a list of tool calls. Everything it learns is emitted as one
// JSON document on stdout, so the parent test never needs to interpret prose.
const HARNESS_SOURCE = `
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const job = JSON.parse(fs.readFileSync(process.env.DSH_FS_JOB, 'utf8'))
const out = { importOk: false, registered: [], results: [], render: [], effects: 0 }

function errOf(e) {
  return { name: (e && e.constructor && e.constructor.name) || 'Error', message: String((e && e.message) || e) }
}

function describe(tool) {
  const rawParams = (tool && tool.parameters) || {}
  const params = (rawParams && rawParams.type === 'object' && rawParams.properties) ? rawParams.properties : rawParams
  const keys = Object.keys(params)
  const requiredKeys = Array.isArray(rawParams && rawParams.required)
    ? rawParams.required
    : keys.filter((k) => params[k] && params[k].required === true)
  return {
    name: tool && tool.name,
    descriptionLength: typeof (tool && tool.description) === 'string' ? tool.description.length : 0,
    paramKeys: keys,
    requiredKeys,
    paramTypes: Object.fromEntries(keys.map((k) => [k, (params[k] && params[k].type) || null])),
    outputSchemaType: tool && tool.output && tool.output.schema ? tool.output.schema.type : null,
    hasExecute: typeof (tool && tool.execute) === 'function',
    hasRender: !!(tool && tool.output && typeof tool.output.render === 'function'),
  }
}

async function main() {
  let mod
  try {
    mod = await import(pathToFileURL(process.env.DSH_FS_ENTRY).href)
  } catch (e) {
    out.importError = errOf(e)
    return
  }
  out.importOk = true
  out.exports = {
    keys: Object.keys(mod).sort(),
    name: typeof mod.name === 'string' ? mod.name : null,
    inject: Array.isArray(mod.inject) ? mod.inject.slice() : null,
    apply: typeof mod.apply,
    Config: typeof mod.Config,
  }
  if (typeof mod.apply !== 'function') return

  let config = job.config
  if (job.useConfigSchema !== false && typeof mod.Config === 'function') {
    try {
      config = mod.Config(job.config || {})
      out.configResolved = JSON.parse(JSON.stringify(config))
    } catch (e) {
      out.configError = errOf(e)
    }
  }

  const tools = new Map()
  const ctx = {
    tools: {
      register(tool) {
        out.registered.push(describe(tool))
        if (tool && typeof tool.name === 'string') tools.set(tool.name, tool)
      },
    },
    effect() {
      out.effects += 1
      return () => {}
    },
    on() {
      return () => {}
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  }

  try {
    if (job.passConfig === false) mod.apply(ctx)
    else mod.apply(ctx, config)
  } catch (e) {
    out.applyError = errOf(e)
  }

  for (const call of job.calls || []) {
    const rec = { id: call.id, tool: call.tool, status: 'returned', isString: false, value: null }
    const tool = tools.get(call.tool)
    if (!tool) {
      rec.status = 'no-tool'
      out.results.push(rec)
      continue
    }
    if (typeof tool.execute !== 'function') {
      rec.status = 'no-execute'
      out.results.push(rec)
      continue
    }
    try {
      const value = await tool.execute(call.args || {})
      rec.isString = typeof value === 'string'
      rec.value = rec.isString ? value : null
      if (!rec.isString) rec.jsonType = typeof value
    } catch (e) {
      rec.status = 'threw'
      rec.error = errOf(e)
    }
    out.results.push(rec)
  }

  for (const tool of tools.values()) {
    const rec = { name: tool.name, ok: false }
    try {
      if (tool.output && typeof tool.output.render === 'function') {
        const blocks = tool.output.render({}, 'sample-value')
        rec.ok = true
        rec.blocks = Array.isArray(blocks)
          ? blocks.map((b) => ({ type: b && b.type, textIsString: typeof (b && b.text) === 'string' }))
          : null
      } else {
        rec.ok = 'no-render'
      }
    } catch (e) {
      rec.error = errOf(e)
    }
    out.render.push(rec)
  }
}

await main()
process.stdout.write(JSON.stringify(out))
`

fs.writeFileSync(HARNESS, HARNESS_SOURCE, 'utf8')

after(() => {
  try {
    fs.rmSync(ROOT, { recursive: true, force: true })
  } catch {
    // temp dir cleanup is best effort; leaving it behind must not fail a run
  }
})

// ------------------------------------------------------------------ helpers

let runCounter = 0

function runJob(job) {
  const jobFile = path.join(ROOT, `job-${++runCounter}.json`)
  fs.writeFileSync(jobFile, JSON.stringify(job), 'utf8')
  const res = spawnSync(process.execPath, [HARNESS], {
    cwd: PLUGIN_DIR,
    env: { ...process.env, DSH_FS_ENTRY: ENTRY, DSH_FS_JOB: jobFile },
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
  })
  assert.equal(res.error, undefined, `child process failed to start: ${res.error && res.error.message}`)
  assert.equal(res.status, 0, `child exited ${res.status}\nstderr: ${(res.stderr || '').slice(0, 2000)}`)
  let parsed
  try {
    parsed = JSON.parse(res.stdout)
  } catch {
    assert.fail(
      `child did not emit JSON.\nstdout: ${(res.stdout || '').slice(0, 2000)}\nstderr: ${(res.stderr || '').slice(0, 2000)}`,
    )
  }
  return parsed
}

// Calls a job and indexes the results by the id given in the call list.
function runCalls(calls, options = {}) {
  const parsed = runJob({ useConfigSchema: true, config: {}, calls, ...options })
  assert.equal(parsed.importOk, true, `import failed: ${parsed.importError && parsed.importError.message}`)
  assert.equal(parsed.applyError, undefined, `apply threw: ${parsed.applyError && parsed.applyError.message}`)
  const byId = {}
  for (const r of parsed.results) byId[r.id] = r
  for (const call of calls) {
    assert.ok(byId[call.id], `no result recorded for ${call.id}`)
    assert.notEqual(byId[call.id].status, 'no-tool', `${call.tool} was never registered`)
  }
  return { parsed, byId }
}

function expectAnswer(result, label) {
  assert.equal(
    result.status,
    'returned',
    `${label} threw instead of answering: ${result.error && result.error.name}: ${result.error && result.error.message}`,
  )
  assert.equal(result.isString, true, `${label} did not return a string (got ${result.jsonType})`)
  assert.ok(result.value.length > 0, `${label} returned an empty report`)
}

function expectErrorReport(result, label) {
  expectAnswer(result, label)
  assert.ok(
    result.value.startsWith('ERROR'),
    `${label} should come back as an ERROR report, got: ${result.value.slice(0, 160)}`,
  )
}

// Builds a font file the plugin's own cmap reader can parse: a table directory
// with a single cmap holding a format 12 subtable. `groups` are inclusive
// [start, end] code point ranges. No glyf/loca data, so it is only usable for
// coverage checks (which never go through harfbuzz), not for subsetting.
function makeSyntheticFont(fileName, groups) {
  const dirLen = 12 + 16
  const subLen = 16 + groups.length * 12
  const cmapLen = 12 + subLen
  const buf = Buffer.alloc(dirLen + cmapLen)

  buf.writeUInt32BE(0x00010000, 0) // sfnt version
  buf.writeUInt16BE(1, 4) // numTables
  buf.write('cmap', 12, 'latin1')
  buf.writeUInt32BE(0, 16) // checksum
  buf.writeUInt32BE(dirLen, 24 - 4) // table offset
  buf.writeUInt32BE(cmapLen, 24) // table length

  const cm = dirLen
  buf.writeUInt16BE(0, cm) // cmap version
  buf.writeUInt16BE(1, cm + 2) // numTables
  buf.writeUInt16BE(3, cm + 4) // platform: Windows
  buf.writeUInt16BE(1, cm + 6) // encoding: UCS-4
  buf.writeUInt32BE(12, cm + 8) // subtable offset, relative to cmap

  const sub = cm + 12
  buf.writeUInt16BE(12, sub) // format 12
  buf.writeUInt16BE(0, sub + 2)
  buf.writeUInt32BE(subLen, sub + 4)
  buf.writeUInt32BE(0, sub + 8) // language
  buf.writeUInt32BE(groups.length, sub + 12)
  groups.forEach(([start, end], i) => {
    const at = sub + 16 + i * 12
    buf.writeUInt32BE(start, at)
    buf.writeUInt32BE(end, at + 4)
    buf.writeUInt32BE(1, at + 8)
  })

  const file = path.join(ROOT, fileName)
  fs.writeFileSync(file, buf)
  return file
}

// A real TrueType font is needed only for the subsetting test, because
// harfbuzz has to actually build a new font. Set DSH_FONT_SUBSET_TEST_FONT to
// pin one; otherwise the usual system paths are probed and the test is skipped.
function findSystemFont() {
  const candidates = [
    process.env.DSH_FONT_SUBSET_TEST_FONT,
    process.env.WINDIR && path.join(process.env.WINDIR, 'Fonts', 'arial.ttf'),
    process.env.WINDIR && path.join(process.env.WINDIR, 'Fonts', 'segoeui.ttf'),
    process.env.WINDIR && path.join(process.env.WINDIR, 'Fonts', 'consola.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/Library/Fonts/Arial.ttf',
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      // not here, try the next one
    }
  }
  return null
}

// -------------------------------------------------------------------- tests

test('apply(ctx) registers both tools with a callable execute and a string output', () => {
  const parsed = runJob({ useConfigSchema: true, config: {}, calls: [] })

  assert.equal(parsed.importOk, true, `import failed: ${parsed.importError && parsed.importError.message}`)
  assert.equal(parsed.applyError, undefined, `apply threw: ${parsed.applyError && parsed.applyError.message}`)
  assert.equal(parsed.exports.name, 'font-subset')
  assert.deepEqual(parsed.exports.inject, ['tools'])
  assert.equal(parsed.exports.apply, 'function')
  assert.equal(parsed.exports.Config, 'function')

  const names = parsed.registered.map((r) => r.name).sort()
  assert.deepEqual(names, ['font_coverage', 'font_subset'], 'apply should register exactly the two documented tools')

  for (const tool of parsed.registered) {
    assert.equal(tool.hasExecute, true, `${tool.name} registered without an execute function`)
    assert.equal(tool.hasRender, true, `${tool.name} registered without output.render`)
    assert.equal(tool.outputSchemaType, 'string', `${tool.name} should declare a string output schema`)
    assert.deepEqual(tool.requiredKeys, ['font'], `${tool.name} should require exactly the font input`)
    assert.equal(tool.paramTypes.font, 'string', `${tool.name}.font should be declared as a string`)
    assert.ok(tool.descriptionLength > 0, `${tool.name} has no description`)
    for (const key of ['text', 'textFile', 'paths']) {
      assert.ok(tool.paramKeys.includes(key), `${tool.name} is missing the ${key} input`)
    }
    assert.equal(tool.paramTypes.paths, 'array', `${tool.name}.paths should be declared as an array`)
  }

  const subset = parsed.registered.find((r) => r.name === 'font_subset')
  for (const key of ['formats', 'outDir', 'dryRun']) {
    assert.ok(subset.paramKeys.includes(key), `font_subset is missing the ${key} input`)
  }
  assert.equal(subset.paramTypes.formats, 'array')
  assert.equal(subset.paramTypes.dryRun, 'boolean')

  // The Config schema is what the host feeds apply(); its defaults are the
  // documented ones.
  assert.deepEqual(parsed.configResolved.formats, ['woff2'])
  assert.equal(parsed.configResolved.maxChars, 20000)

  const rendered = parsed.render.filter((r) => r.ok === true)
  assert.equal(rendered.length, 2, `output.render failed: ${JSON.stringify(parsed.render)}`)
  for (const rec of rendered) {
    assert.ok(Array.isArray(rec.blocks) && rec.blocks.length >= 1, `${rec.name} render returned no blocks`)
    assert.equal(rec.blocks[0].type, 'text', `${rec.name} render should emit a text block`)
    assert.equal(rec.blocks[0].textIsString, true)
  }
})

test('apply(ctx) without a resolved config still registers both tools', () => {
  const parsed = runJob({ passConfig: false, calls: [] })
  assert.equal(parsed.applyError, undefined, `apply threw: ${parsed.applyError && parsed.applyError.message}`)
  assert.deepEqual(parsed.registered.map((r) => r.name).sort(), ['font_coverage', 'font_subset'])
})

test('missing and malformed font arguments come back as ERROR reports, not exceptions', () => {
  const absent = path.join(ROOT, 'definitely-not-a-font.ttf')
  const { byId } = runCalls([
    { id: 'subset-no-args', tool: 'font_subset', args: {} },
    { id: 'subset-absent-font', tool: 'font_subset', args: { font: absent, text: 'abc' } },
    { id: 'subset-number-font', tool: 'font_subset', args: { font: 42, text: 'abc' } },
    { id: 'coverage-no-args', tool: 'font_coverage', args: {} },
    { id: 'coverage-absent-font', tool: 'font_coverage', args: { font: absent, text: 'abc' } },
    { id: 'coverage-number-font', tool: 'font_coverage', args: { font: 42, text: 'abc' } },
    { id: 'coverage-number-text', tool: 'font_coverage', args: { font: 42, text: 12345 } },
  ])
  for (const [id, result] of Object.entries(byId)) {
    if (result.status === 'threw' && result.error && result.error.name === 'ToolArgsError') continue
    expectErrorReport(result, id)
  }
})

test('font_subset rejects an empty character set, an unsupported format and too many characters', () => {
  const font = makeSyntheticFont('reject.ttf', [[0x41, 0x5a]])

  const plain = runCalls([
    { id: 'empty-text', tool: 'font_subset', args: { font, text: '' } },
    { id: 'bad-format', tool: 'font_subset', args: { font, text: 'ABC', formats: ['eot'] } },
    { id: 'absent-textfile', tool: 'font_subset', args: { font, textFile: path.join(ROOT, 'nope.md') } },
  ])
  for (const [id, result] of Object.entries(plain.byId)) expectErrorReport(result, id)

  // The character cap is configurable; a config below the input size must refuse
  // the work instead of grinding through it.
  const capped = runCalls([{ id: 'too-many', tool: 'font_subset', args: { font, text: 'ABCDEF' } }], {
    config: { maxChars: 5 },
  })
  expectErrorReport(capped.byId['too-many'], 'too-many')
})

test('font_coverage names exactly the characters the font lacks, including outside the BMP', () => {
  const bmp = makeSyntheticFont('cmap-bmp.ttf', [[0x41, 0x5a], [0x4e2d, 0x4e2d]]) // A-Z and 中
  const wide = makeSyntheticFont('cmap-format12.ttf', [[0x41, 0x5a], [0x20bb7, 0x20bb7]]) // A-Z and 𠮷

  const { byId } = runCalls([
    { id: 'all-covered', tool: 'font_coverage', args: { font: bmp, text: 'AB\u4e2d' } },
    { id: 'one-missing', tool: 'font_coverage', args: { font: bmp, text: 'AB\u4e2d\u{20bb7}' } },
    { id: 'wide-covered', tool: 'font_coverage', args: { font: wide, text: 'A\u{20bb7}' } },
    { id: 'wide-missing', tool: 'font_coverage', args: { font: wide, text: 'A\u4e2d' } },
  ])
  for (const [id, result] of Object.entries(byId)) {
    expectAnswer(result, id)
    assert.equal(result.value.startsWith('ERROR'), false, `${id} should be a coverage report, got: ${result.value.slice(0, 120)}`)
  }

  assert.equal(byId['all-covered'].value.includes('\u{20bb7}'), false, 'a covered character should not be listed as missing')
  assert.equal(byId['one-missing'].value.includes('\u{20bb7}'), true, 'the character the font lacks should be named in the report')
  assert.equal(
    byId['wide-covered'].value.includes('\u{20bb7}'),
    false,
    'format 12 coverage outside the BMP was not honoured (the character is in the font)',
  )
  assert.equal(byId['wide-missing'].value.includes('\u4e2d'), true, 'a missing BMP character should be named in the report')
})

test('font_coverage does not treat control characters as missing glyphs', () => {
  const font = makeSyntheticFont('cmap-ctrl.ttf', [[0x41, 0x5a]])
  // Both inputs hold exactly one code point below 0x20. They have no glyph, so
  // the two reports have to be identical; if the filter were gone, each report
  // would name its own control character and they would differ.
  const { byId } = runCalls([
    { id: 'newline', tool: 'font_coverage', args: { font, text: '\n' } },
    { id: 'carriage-return', tool: 'font_coverage', args: { font, text: '\r' } },
  ])
  expectAnswer(byId.newline, 'newline')
  expectAnswer(byId['carriage-return'], 'carriage-return')
  assert.equal(
    byId.newline.value,
    byId['carriage-return'].value,
    'control characters are being reported as missing glyphs',
  )
})

test('character collection walks a source tree but skips binaries and node_modules', () => {
  // Covers A-Z only, so 𠮷 shows up in a report exactly when it was harvested.
  const font = makeSyntheticFont('cmap-harvest.ttf', [[0x41, 0x5a]])
  const tree = path.join(ROOT, 'tree')
  fs.mkdirSync(path.join(tree, 'nested'), { recursive: true })
  fs.mkdirSync(path.join(tree, 'assets'), { recursive: true })
  fs.mkdirSync(path.join(tree, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(tree, 'index.html'), 'AB')
  fs.writeFileSync(path.join(tree, 'nested', 'extra.css'), 'Z')
  fs.writeFileSync(path.join(tree, 'assets', 'logo.png'), '\u{20bb7}')
  fs.writeFileSync(path.join(tree, 'node_modules', 'dep.js'), '\u{20bb7}')

  const { byId } = runCalls([
    { id: 'tree', tool: 'font_coverage', args: { font, paths: [tree] } },
    { id: 'binary-only', tool: 'font_coverage', args: { font, paths: [path.join(tree, 'assets', 'logo.png')] } },
    { id: 'js-file', tool: 'font_coverage', args: { font, paths: [path.join(tree, 'node_modules', 'dep.js')] } },
    { id: 'text-file', tool: 'font_coverage', args: { font, textFile: path.join(tree, 'node_modules', 'dep.js') } },
  ])

  expectAnswer(byId.tree, 'tree')
  assert.equal(
    byId.tree.value.includes('\u{20bb7}'),
    false,
    'the recursive walk read a .png or a file under node_modules',
  )

  // A .png is not a text source, so nothing is harvested from it at all.
  expectErrorReport(byId['binary-only'], 'binary-only')

  // The same character is harvested when it really is in a text file, which is
  // what makes the negative assertion above meaningful.
  expectAnswer(byId['js-file'], 'js-file')
  assert.equal(byId['js-file'].value.includes('\u{20bb7}'), true, '.js files should be harvested')
  expectAnswer(byId['text-file'], 'text-file')
  assert.equal(byId['text-file'].value.includes('\u{20bb7}'), true, 'textFile input should be read')
})

test('fonts the cmap reader cannot parse are reported instead of guessed', () => {
  const garbageTtf = path.join(ROOT, 'garbage.ttf')
  const garbageWoff2 = path.join(ROOT, 'garbage.woff2')
  fs.writeFileSync(garbageTtf, Buffer.from('this is not a font'))
  fs.writeFileSync(garbageWoff2, Buffer.from('this is not a font'))

  const { byId } = runCalls([
    { id: 'ttf', tool: 'font_coverage', args: { font: garbageTtf, text: 'abc' } },
    { id: 'woff2', tool: 'font_coverage', args: { font: garbageWoff2, text: 'abc' } },
    { id: 'subset', tool: 'font_subset', args: { font: garbageWoff2, text: 'abc', dryRun: true, outDir: path.join(ROOT, 'garbage-out') } },
  ])

  for (const id of ['ttf', 'woff2']) {
    expectAnswer(byId[id], id)
    assert.equal(byId[id].value.startsWith('ERROR'), false, `${id} should explain why it cannot judge coverage`)
  }
  assert.notEqual(
    byId.ttf.value,
    byId.woff2.value,
    'a compressed wrapper and an unreadable sfnt should not get the same explanation',
  )

  // A corrupt font must surface as a failed run, not as a rejected promise.
  expectAnswer(byId.subset, 'subset')
  assert.equal(byId.subset.value.startsWith('ERROR'), false)
})

test('font_subset writes one smaller font per format, and a dry run writes nothing', (t) => {
  const font = findSystemFont()
  if (!font) {
    t.skip('no system TrueType font available to subset')
    return
  }

  const writeDir = path.join(ROOT, 'out-write')
  const dryDir = path.join(ROOT, 'out-dry')
  const text = 'The quick brown fox jumps over the lazy dog 0123456789'

  const { byId } = runCalls([
    { id: 'write', tool: 'font_subset', args: { font, text, outDir: writeDir, formats: ['woff2', 'woff'] } },
    { id: 'dry', tool: 'font_subset', args: { font, text, outDir: dryDir, dryRun: true } },
    { id: 'coverage', tool: 'font_coverage', args: { font, text } },
  ])

  expectAnswer(byId.write, 'write')
  assert.equal(byId.write.value.startsWith('ERROR'), false, `subset failed: ${byId.write.value.slice(0, 200)}`)

  const base = path.basename(font, path.extname(font))
  const sourceSize = fs.statSync(font).size
  for (const format of ['woff2', 'woff']) {
    const written = path.join(writeDir, `${base}.${format}`)
    assert.ok(fs.existsSync(written), `expected a subset at ${written}`)
    const size = fs.statSync(written).size
    assert.ok(size > 0, `${format} subset is empty`)
    assert.ok(size < sourceSize, `a ${size} byte ${format} subset is not smaller than the ${sourceSize} byte source font`)
  }

  assert.equal(fs.existsSync(dryDir), false, 'a dry run created its output directory')

  expectAnswer(byId.coverage, 'coverage')
  assert.equal(byId.coverage.value.startsWith('ERROR'), false)
})

// ------------------------------------------------------------------ formats

// `ttf` is the name users write (Config, parameter description and README all
// say ttf); the converter underneath only knows `truetype`. This test locks the
// translation by checking the bytes: a real TrueType subset is a bare sfnt, not
// a wOFF/wOF2 container, and it really lands on disk as `<base>.ttf`.
test('font_subset maps the ttf format name to a bare TrueType subset on disk', (t) => {
  const font = findSystemFont()
  if (!font) {
    t.skip('no system TrueType font available to subset')
    return
  }

  const outDir = path.join(ROOT, 'out-ttf')
  const text = 'The quick brown fox jumps over the lazy dog 0123456789'
  const { byId } = runCalls([
    { id: 'all', tool: 'font_subset', args: { font, text, outDir, formats: ['woff2', 'woff', 'ttf'] } },
  ])

  const result = byId.all
  expectAnswer(result, 'all')
  assert.equal(result.value.startsWith('ERROR'), false, `subset failed: ${result.value.slice(0, 300)}`)
  assert.doesNotMatch(
    result.value,
    /Unsupported target format/u,
    `the public format name leaked into subset-font: ${result.value.slice(0, 300)}`,
  )

  const base = path.basename(font, path.extname(font))
  const sourceSize = fs.statSync(font).size
  for (const format of ['woff2', 'woff', 'ttf']) {
    const written = path.join(outDir, `${base}.${format}`)
    assert.ok(fs.existsSync(written), `expected a subset at ${written}`)
    const buf = fs.readFileSync(written)
    assert.ok(buf.length > 0, `${format} subset is empty`)
    assert.ok(
      buf.length < sourceSize,
      `a ${buf.length} byte ${format} subset is not smaller than the ${sourceSize} byte source font`,
    )
    const signature = buf.toString('latin1', 0, 4)
    if (format === 'ttf') {
      const isSfnt = ['\u0000\u0001\u0000\u0000', 'true', 'OTTO', 'ttcf'].includes(signature)
      assert.ok(
        isSfnt,
        `.ttf is not a bare sfnt font (first four bytes ${JSON.stringify(signature)}); it is a compressed wrapper`,
      )
      assert.notEqual(signature.slice(0, 3), 'wOF', `.ttf carries a woff/woff2 container signature ${JSON.stringify(signature)}`)
    } else {
      const expected = format === 'woff2' ? 'wOF2' : 'wOFF'
      assert.equal(signature, expected, `${format} output does not carry the ${expected} signature`)
    }
  }
})

test('font_subset reports a non-array formats value instead of throwing a TypeError', () => {
  const font = makeSyntheticFont('formats-nonarray.ttf', [[0x41, 0x5a]])

  const { byId } = runCalls([
    { id: 'string', tool: 'font_subset', args: { font, text: 'ABC', formats: 'ttf', dryRun: true } },
    { id: 'number', tool: 'font_subset', args: { font, text: 'ABC', formats: 42, dryRun: true } },
  ])

  for (const [id, result] of Object.entries(byId)) {
    if (result.status === 'threw' && result.error && result.error.name === 'ToolArgsError') {
      assert.match(result.error.message, /formats/u)
      continue
    }
    expectErrorReport(result, id)
    assert.match(
      result.value,
      /formats 必须是数组/u,
      `${id} should name the formats input in a readable error, got: ${result.value.slice(0, 200)}`,
    )
    assert.doesNotMatch(result.value, /is not a function/u, `${id} leaked a TypeError message: ${result.value.slice(0, 200)}`)
  }

  // The same guard applies when the value comes from the resolved config rather
  // than the tool arguments (the uncooked apply(ctx) path).
  const fromConfig = runCalls(
    [{ id: 'config-string', tool: 'font_subset', args: { font, text: 'ABC', dryRun: true } }],
    { useConfigSchema: false, config: { formats: 'ttf' } },
  )
  expectErrorReport(fromConfig.byId['config-string'], 'config-string')
  assert.match(fromConfig.byId['config-string'].value, /formats 必须是数组/u)
})

test('font_subset says no format was specified when formats is an empty array', () => {
  const font = makeSyntheticFont('formats-empty.ttf', [[0x41, 0x5a]])
  const { byId } = runCalls([
    { id: 'empty', tool: 'font_subset', args: { font, text: 'ABC', formats: [], dryRun: true } },
  ])

  expectErrorReport(byId.empty, 'empty')
  assert.match(
    byId.empty.value,
    /没有指定格式/u,
    `an empty array should be reported as no format, got: ${byId.empty.value.slice(0, 200)}`,
  )
  assert.doesNotMatch(
    byId.empty.value,
    /所有格式都失败/u,
    'an empty formats list must not be reported as every format failing',
  )
})
