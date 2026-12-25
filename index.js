// font-subset (dsh-font-subset) — DSH plugin entrypoint.
// Core cmap coverage & subsetting live in ./lib/subset.js so DSH and stdio MCP share them.

import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import subsetFont from 'subset-font'
import { runCoverage, runSubset } from './lib/subset.js'

export const name = 'font-subset'
export const inject = ['tools']

export const Config = Schema.object({
  outputDir: Schema.string().default('').description('子集文件输出目录；留空则与源字体同目录。'),
  formats: Schema.array(Schema.string()).default(['woff2']).description('输出格式：woff2 / woff / ttf。'),
  maxChars: Schema.number().default(20000).description('单次最多处理的不同字符数，防止误传整本书。'),
})

function registerSubset(ctx, config) {
  ctx.tools.register(
    defineTool({
      name: 'font_subset',
      description:
        'Cut a font down to the characters that are actually used, and report the size before and ' +
        'after. Chinese webfonts are 5-15 MB; the few hundred characters a page really needs fit in ' +
        'tens of KB. Characters may come from a string, a text file, or a source tree (html/vue/js/' +
        'css). Also reports characters the font does not contain, which would otherwise silently ' +
        'render as tofu boxes after subsetting.',
      parameters: {
        font: { type: 'string', required: true, description: '字体文件：ttf / otf / woff / woff2。' },
        text: { type: 'string', description: '直接给出要保留的字符。' },
        textFile: { type: 'string', description: '从这个文件里取字符。' },
        paths: {
          type: 'array',
          description: '从这些文件或目录里收集字符（html/vue/js/ts/css/json/md/txt）。',
          items: { type: 'string' },
        },
        formats: {
          type: 'array',
          description: '输出格式：woff2 / woff / ttf，默认用配置里的（woff2）。',
          items: { type: 'string' },
        },
        outDir: { type: 'string', description: '输出目录，默认与源字体同目录或用配置。' },
        dryRun: { type: 'boolean', description: '只报告，不写文件。' },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
      async execute(args) {
        return runSubset(args, config ?? {}, subsetFont)
      },
    }),
  )
}

function registerCoverage(ctx) {
  ctx.tools.register(
    defineTool({
      name: 'font_coverage',
      description:
        'Report which characters of a text are missing from a font, without writing anything. Use it ' +
        'before subsetting: subsetting silently drops characters the font lacks, and they show up ' +
        'later as tofu boxes.',
      parameters: {
        font: { type: 'string', required: true, description: '字体文件（缺字检查需要 ttf / otf 原件）。' },
        text: { type: 'string', description: '要检查的字符。' },
        textFile: { type: 'string', description: '从这个文件里取字符。' },
        paths: {
          type: 'array',
          description: '从这些文件或目录里收集字符。',
          items: { type: 'string' },
        },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
      async execute(args) {
        return runCoverage(args)
      },
    }),
  )
}

export function apply(ctx, config) {
  registerSubset(ctx, config)
  registerCoverage(ctx)
}
