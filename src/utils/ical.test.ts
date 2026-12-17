import { describe, expect, it } from "vitest"
import { escapeText, fold, toIcs, toIcsDate } from "./ical"

describe("ical", () => {
  it("escapes backslash, semicolon, comma and newlines", () => {
    expect(escapeText("a\\b;c,d\ne\r\nf")).toBe("a\\\\b\\;c\\,d\\ne\\nf")
  })

  it("turns a lone CR into a newline and strips other control characters", () => {
    expect(escapeText("a\rb\x00c\x1Fd\x7Fe\tf")).toBe("a\\nbcde\tf")
  })

  it("formats a UTC date-time", () => {
    expect(toIcsDate(new Date("2026-04-15T10:05:09.123Z"))).toBe("20260415T100509Z")
  })

  it("folds at 75 octets without splitting multi-byte characters", () => {
    const line = `SUMMARY:${"ä".repeat(100)}`
    const folded = fold(line).split("\r\n")
    expect(folded.length).toBeGreaterThan(1)
    for (const part of folded) expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75)
    expect(folded.slice(1).every((p) => p.startsWith(" "))).toBe(true)
    expect(folded.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(line)
  })

  it("leaves short lines alone and ends every line with CRLF", () => {
    expect(toIcs(["BEGIN:VCALENDAR", "END:VCALENDAR"])).toBe("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")
  })
})
