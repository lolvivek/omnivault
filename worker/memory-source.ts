/**
 * Reads one file the user shared from their own storage.
 *
 * There is no OAuth handshake here: the user pastes a link that is already
 * public ("anyone with the link"), and the Worker downloads the text once. That
 * keeps the page honest — what is saved is a real copy of the file, and the
 * assistant can quote it — without pretending a drive is mounted.
 *
 * Only Google Drive, Google Docs and Dropbox links are accepted. The host is
 * checked against an allowlist before any request is made, so the Worker cannot
 * be pointed at an internal address.
 */

export type MemorySourceId = 'google_drive' | 'dropbox'

export class MemorySourceError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Files larger than this are refused before the body is read. */
const MAX_SOURCE_BYTES = 512 * 1024

/** What one memory may contribute to the model, in characters. */
export const MAX_MEMORY_CHARS = 20_000

const FILE_ID = /\/file\/d\/([A-Za-z0-9_-]{10,})/
const DOC_ID = /\/document\/d\/([A-Za-z0-9_-]{10,})/

/** Provider hosts a download may answer from. */
const DOWNLOAD_HOSTS = new Set([
  'drive.google.com',
  'docs.google.com',
  'www.dropbox.com',
  'dropbox.com',
  'dl.dropboxusercontent.com',
])

/** Content hosts the two providers redirect a download to. */
const DOWNLOAD_HOST_SUFFIXES = ['googleusercontent.com', 'dropboxusercontent.com']

/**
 * Where the download actually landed. A provider link redirects to a content
 * host, and a redirect must never carry the Worker to an address the link
 * allowlist would have refused — otherwise the endpoint becomes a proxy for
 * whatever the far end chooses to answer with.
 */
function isAllowedDownloadHost(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false

  const host = parsed.hostname.toLowerCase()
  if (DOWNLOAD_HOSTS.has(host)) return true
  return DOWNLOAD_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

interface ResolvedSource {
  source: MemorySourceId
  /** The URL that actually returns the file body. */
  url: string
  /** A readable name, before the response headers are known. */
  name: string
}

/** Turns a share link into the direct-download URL for its provider. */
export function resolveMemoryLink(raw: string): ResolvedSource {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new MemorySourceError('invalid_url', 'Paste the full link, starting with https://')
  }

  if (url.protocol !== 'https:') {
    throw new MemorySourceError('invalid_url', 'The link must use https.')
  }

  const host = url.hostname.toLowerCase()

  if (host === 'drive.google.com') {
    const match = FILE_ID.exec(url.pathname) ?? FILE_ID.exec(url.search)
    if (!match?.[1]) {
      throw new MemorySourceError(
        'unsupported_link',
        'That Google Drive link is not a file. Open the file, then Share → Copy link.',
      )
    }
    return {
      source: 'google_drive',
      url: `https://drive.google.com/uc?export=download&id=${match[1]}`,
      name: `Drive file ${match[1].slice(0, 8)}`,
    }
  }

  if (host === 'docs.google.com') {
    const match = DOC_ID.exec(url.pathname)
    if (!match?.[1]) {
      throw new MemorySourceError(
        'unsupported_link',
        'Only Google Docs documents can be read. Spreadsheets and slides are not supported yet.',
      )
    }
    return {
      source: 'google_drive',
      url: `https://docs.google.com/document/d/${match[1]}/export?format=txt`,
      name: `Google Doc ${match[1].slice(0, 8)}`,
    }
  }

  if (host === 'www.dropbox.com' || host === 'dropbox.com' || host === 'dl.dropboxusercontent.com') {
    const direct = new URL(url.toString())
    direct.hostname = 'dl.dropboxusercontent.com'
    direct.searchParams.delete('dl')
    direct.searchParams.set('dl', '1')
    const last = url.pathname.split('/').filter(Boolean).pop() ?? 'Dropbox file'
    return { source: 'dropbox', url: direct.toString(), name: decodeURIComponent(last) }
  }

  throw new MemorySourceError(
    'unsupported_host',
    'Only Google Drive, Google Docs and Dropbox links are supported.',
  )
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole: string, entity: string) => {
    const key = entity.toLowerCase()
    if (key.startsWith('#')) {
      const code = key.startsWith('#x')
        ? Number.parseInt(key.slice(2), 16)
        : Number.parseInt(key.slice(1), 10)
      // A malformed code point must not throw: the page still has to be read.
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole
      return String.fromCodePoint(code)
    }
    return ENTITIES[key] ?? whole
  })
}

/**
 * Reads at most `limit` bytes. `response.text()` would buffer a whole body that
 * declared no length, so a large or endless reply could exhaust the isolate.
 */
async function readCapped(response: Response, limit: number): Promise<string> {
  if (!response.body) return ''

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue

      const room = limit - total
      if (room <= 0) break
      const slice = value.byteLength > room ? value.subarray(0, room) : value
      chunks.push(slice)
      total += slice.byteLength
      if (total >= limit) break
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

/** Good enough for the pages these providers serve: text stays, markup goes. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function fileNameFrom(headers: Headers): string | null {
  const disposition = headers.get('content-disposition') ?? ''
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1]).replace(/["']/g, '').trim() || null
  } catch {
    return match[1].replace(/["']/g, '').trim() || null
  }
}

export interface MemoryDocument {
  source: MemorySourceId
  name: string
  sourceUrl: string
  text: string
}

/** Downloads and normalises the file. Throws `MemorySourceError` for every
 *  expected failure, so the API can answer with a readable message. */
export async function readMemoryDocument(raw: string): Promise<MemoryDocument> {
  const resolved = resolveMemoryLink(raw)

  let response: Response
  try {
    response = await fetch(resolved.url, {
      redirect: 'follow',
      headers: { accept: 'text/plain, text/markdown, text/html;q=0.8, */*;q=0.5' },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new MemorySourceError(
      'source_unreachable',
      'The link did not answer. Check that sharing is set to “anyone with the link”.',
    )
  }

  if (!response.ok) {
    throw new MemorySourceError(
      'source_unreachable',
      `The link answered ${response.status}. Check that sharing is set to “anyone with the link”.`,
    )
  }

  if (!isAllowedDownloadHost(response.url)) {
    throw new MemorySourceError(
      'source_unreachable',
      'That link redirected somewhere OmniVault does not download from.',
    )
  }

  const declared = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_SOURCE_BYTES) {
    throw new MemorySourceError('source_too_large', 'That file is larger than 512 KB.')
  }

  const rawBody = await readCapped(response, MAX_SOURCE_BYTES)
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
  const looksLikeHtml = contentType.includes('html') || /^\s*<(!doctype|html)/i.test(rawBody)
  const text = (looksLikeHtml ? htmlToText(rawBody) : rawBody).replace(/\r\n?/g, '\n').trim()

  if (/virus scan warning|too large to scan/i.test(text)) {
    throw new MemorySourceError(
      'source_too_large',
      'Google will not download that file directly. Turn it into a Google Doc, then copy that link.',
    )
  }

  if (text.length < 20) {
    throw new MemorySourceError(
      'source_empty',
      'That page had no readable text. A Google Doc or a plain text file works best.',
    )
  }

  return {
    source: resolved.source,
    name: (fileNameFrom(response.headers) ?? resolved.name).slice(0, 120),
    sourceUrl: resolved.url,
    text: text.slice(0, MAX_MEMORY_CHARS),
  }
}
