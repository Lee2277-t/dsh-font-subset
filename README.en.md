# dsh-font-subset

[![CI](https://github.com/Lee2277-t/dsh-font-subset/actions/workflows/ci.yml/badge.svg)](https://github.com/Lee2277-t/dsh-font-subset/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

English | [中文](README.md)

Cut a font down to the characters a page or project actually uses, and report the characters the font lacks. A 9 MB Chinese webfont becomes a few KB of `woff2` — and a glyph missing from the font is caught before it ships as a tofu box.

## Why

Chinese webfonts are typically 5–15 MB, while a landing page may only use a few hundred characters. Subsetting is deterministic: drop the glyphs nothing references and the file shrinks accordingly. The same pass doubles as a pre-ship check, because a subsetter would otherwise discard missing glyphs silently.

`font_coverage` reads the font's `cmap` table directly. It supports format 4 (BMP) and format 12 (beyond the BMP), reports undecidable cases as undecidable, and explains that `.woff` / `.woff2` inputs cannot be checked this way — their tables are compressed.

## Install

```bash
dsh plugin add github:Lee2277-t/dsh-font-subset
```

Installs as a DSH bundle. The `subset-font` dependency is a WebAssembly build of HarfBuzz, so no native toolchain is needed.

## Usage

- `font_subset({ font, text })` — characters from a literal string.
- `font_subset({ font, textFile })` — characters from a text file.
- `font_subset({ font, paths })` — recursive scan of `html`, `vue`, `js`, `ts`, `css`, `json`, `md` and `txt` files; `dryRun: true` reports sizes without writing.
- `font_coverage({ font })` — report missing characters only.

```text
font_subset({ font: "C:/Windows/Fonts/simhei.ttf", text: "人工智能生成合成内容标识办法" })
9.29 MB → 2.5 KB woff2 (-99.97%)
```

## Configuration

```yaml
formats: [woff2]   # woff2 / woff / ttf
outputDir: ""      # next to the source font when empty
maxChars: 20000    # refuse requests with more distinct characters
```

## Limitations

- Variable-font weight-axis subsetting is not supported; the variable font is flattened.
- Missing-glyph checks need the `.ttf` / `.otf` source.
- Font licensing is not evaluated; subsetting does not change license terms.
- Not a general font-format converter.

## License

MIT. See [LICENSE](LICENSE).
