import assert from 'node:assert/strict'
import { test } from 'node:test'

import { renderMarkdown } from '../web/js/markdown.js'

test('escapes html', () => {
  assert.equal(renderMarkdown('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;')
})

test('code fences, inline code, bold, newlines', () => {
  assert.equal(renderMarkdown('a\n```\n<x>\n```'), 'a<br><pre><code>&lt;x&gt;</code></pre>')
  assert.equal(renderMarkdown('use `KSampler` **now**'), 'use <code>KSampler</code> <strong>now</strong>')
})
