/** Minimal RFC 5545 writer for the public events feed. */

/** Escapes a TEXT property value. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n")
}

/** A UTC DATE-TIME value: YYYYMMDDTHHMMSSZ. */
export function toIcsDate(d: Date): string {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "")
}

const encoder = new TextEncoder()

/** Folds a content line to at most 75 octets per line, without splitting a character. */
export function fold(line: string): string {
  const parts: string[] = []
  let current = ""
  let octets = 0
  for (const char of line) {
    const size = encoder.encode(char).length
    // Continuation lines start with a space, which counts toward the 75 octets.
    if (octets + size > 75) {
      parts.push(current)
      current = " "
      octets = 1
    }
    current += char
    octets += size
  }
  parts.push(current)
  return parts.join("\r\n")
}

/** Joins content lines into an iCalendar document with CRLF line endings. */
export function toIcs(lines: string[]): string {
  return `${lines.map(fold).join("\r\n")}\r\n`
}
