import { describe, expect, it } from 'vitest'
import { htmlToText, MemorySourceError, resolveMemoryLink } from './memory-source'

const DOC_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'

describe('resolveMemoryLink', () => {
  it('turns a Google Docs edit link into a text export', () => {
    const resolved = resolveMemoryLink(`https://docs.google.com/document/d/${DOC_ID}/edit?usp=sharing`)
    expect(resolved.source).toBe('google_drive')
    expect(resolved.url).toBe(`https://docs.google.com/document/d/${DOC_ID}/export?format=txt`)
  })

  it('turns a Google Drive file link into a download', () => {
    const resolved = resolveMemoryLink(`https://drive.google.com/file/d/${DOC_ID}/view?usp=sharing`)
    expect(resolved.url).toBe(`https://drive.google.com/uc?export=download&id=${DOC_ID}`)
  })

  it('rewrites a Dropbox share link to the direct host', () => {
    const resolved = resolveMemoryLink('https://www.dropbox.com/s/abc123/notes.txt?dl=0')
    expect(resolved.source).toBe('dropbox')
    expect(resolved.url).toBe('https://dl.dropboxusercontent.com/s/abc123/notes.txt?dl=1')
    expect(resolved.name).toBe('notes.txt')
  })

  it('refuses other hosts so the Worker cannot be aimed inward', () => {
    expect(() => resolveMemoryLink('https://localhost:8787/secret')).toThrow(MemorySourceError)
    expect(() => resolveMemoryLink('https://example.com/notes.txt')).toThrow(/Only Google Drive/)
    expect(() => resolveMemoryLink('http://docs.google.com/document/d/abc/edit')).toThrow(/https/)
    expect(() => resolveMemoryLink('not a link')).toThrow(/https:\/\//)
  })

  it('refuses a Drive folder and a Google Sheet', () => {
    expect(() => resolveMemoryLink(`https://drive.google.com/drive/folders/${DOC_ID}`)).toThrow(/not a file/)
    expect(() => resolveMemoryLink(`https://docs.google.com/spreadsheets/d/${DOC_ID}/edit`)).toThrow(
      /Only Google Docs/,
    )
  })
})

describe('htmlToText', () => {
  it('keeps the words and drops markup, scripts and entities', () => {
    const html = [
      '<!doctype html><html><head><style>p{color:red}</style></head>',
      '<body><h1>Project &amp; notes</h1><script>alert(1)</script>',
      '<p>First line</p><p>Second&nbsp;line</p></body></html>',
    ].join('')

    const text = htmlToText(html)
    expect(text).toContain('Project & notes')
    expect(text).toContain('First line\nSecond line')
    expect(text).not.toContain('alert(1)')
    expect(text).not.toContain('color:red')
    expect(text).not.toContain('<')
  })
})
