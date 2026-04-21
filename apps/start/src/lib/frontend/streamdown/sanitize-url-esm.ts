const BLANK_URL = 'about:blank'
const DANGEROUS_PROTOCOL_PATTERN = /^(javascript|data|vbscript):/i

/**
 * ESM compatibility layer for Mermaid's @braintree/sanitize-url import.
 *
 * The upstream package is CommonJS-only in this lockfile, while Mermaid's lazy
 * ESM chunks import a named `sanitizeUrl` export. Vite dev can otherwise serve
 * the CommonJS file directly to the browser, which breaks markdown rendering.
 */
export function sanitizeUrl(url?: string): string {
  if (!url) {
    return BLANK_URL
  }

  const trimmedUrl = url.trim()

  if (!trimmedUrl) {
    return BLANK_URL
  }

  const decodedUrl = stripControlCharacters(
    decodeHtmlEntities(decodeUrlSafely(trimmedUrl)),
  ).trim()

  const normalizedScheme = decodedUrl
    .replace(/&colon;/gi, ':')
    .split(':', 1)[0]
    ?.toLowerCase()

  if (
    normalizedScheme &&
    DANGEROUS_PROTOCOL_PATTERN.test(`${normalizedScheme}:`)
  ) {
    return BLANK_URL
  }

  return decodedUrl || BLANK_URL
}

function decodeUrlSafely(url: string): string {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&colon;/gi, ':')
    .replace(/&#(\d+);?/g, (_, codePoint: string) =>
      String.fromCodePoint(Number.parseInt(codePoint, 10)),
    )
    .replace(/&#x([0-9a-f]+);?/gi, (_, codePoint: string) =>
      String.fromCodePoint(Number.parseInt(codePoint, 16)),
    )
}

function stripControlCharacters(value: string): string {
  let output = ''

  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    const isAsciiControl = codePoint <= 0x1f || codePoint === 0x7f
    const isUnicodeControl =
      (codePoint >= 0x80 && codePoint <= 0x9f) ||
      (codePoint >= 0x2000 && codePoint <= 0x200d) ||
      codePoint === 0xfeff

    if (!isAsciiControl && !isUnicodeControl) {
      output += character
    }
  }

  return output
}

export default { sanitizeUrl }
