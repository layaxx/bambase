// The `_` prefix keeps Astro from serving this file as a route.
import type { APIContext } from "astro"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type * as EventsApi from "@/utils/api/events"
import type { Event } from "@/utils/api/events"
import { GET } from "./events.ics"

const mockFetch = vi.hoisted(() => vi.fn())

vi.mock("@/utils/prisma", () => ({ default: {} }))
vi.mock("@/utils/api/events", async (importOriginal) => ({
  ...(await importOriginal<typeof EventsApi>()),
  fetchCalendarEvents: mockFetch,
}))

const event: Event = {
  id: "evt1",
  slug: "sommerfest",
  title: "Sommerfest, mit Band; draußen",
  description: "Grillen\nund Musik",
  start: "2027-06-01T16:00:00.000Z",
  end: "2027-06-01T22:00:00.000Z",
  organizer: "Fachschaft",
  category: "party",
  hidden: false,
  map_location: {
    id: "loc1",
    slug: "markusplatz",
    name: "Markusplatz",
    lat: 49.9,
    lon: 10.88,
    category: "university",
    address: { street: "Markusplatz", streetNumber: "1", zip: "96047", city: "Bamberg" },
  },
}

async function get(query = "", locale = "de") {
  const url = new URL(`https://bambase.de/events.ics${query}`)
  const res = await GET({ url, locals: { locale } } as unknown as APIContext)
  // Unfolds the 75-octet continuation lines, so that assertions can match whole properties.
  const lines = (await res.text()).replace(/\r\n /g, "").split("\r\n")
  return { res, lines }
}

beforeEach(() => {
  mockFetch.mockReset()
  mockFetch.mockResolvedValue([])
})

describe("GET /events.ics", () => {
  it("writes each event as a VEVENT with escaped text, location and coordinates", async () => {
    mockFetch.mockResolvedValue([event])
    const { res, lines } = await get()

    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("text/calendar; charset=utf-8")
    expect(lines[0]).toBe("BEGIN:VCALENDAR")
    expect(lines.at(-2)).toBe("END:VCALENDAR")
    const vevent = lines.slice(lines.indexOf("BEGIN:VEVENT"), lines.indexOf("END:VEVENT") + 1)
    expect(vevent).toEqual([
      "BEGIN:VEVENT",
      "UID:evt1@bambase.de",
      expect.stringMatching(/^DTSTAMP:\d{8}T\d{6}Z$/),
      "DTSTART:20270601T160000Z",
      "DTEND:20270601T220000Z",
      "SUMMARY:Sommerfest\\, mit Band\\; draußen",
      "DESCRIPTION:Grillen\\nund Musik\\n\\nFachschaft\\nhttps://bambase.de/event/sommerfest",
      "URL:https://bambase.de/event/sommerfest",
      "CATEGORIES:Party",
      "LOCATION:Markusplatz\\, Markusplatz 1\\, 96047 Bamberg",
      "GEO:49.9;10.88",
      "END:VEVENT",
    ])
  })

  it("uses the custom location and writes no GEO without a map location", async () => {
    mockFetch.mockResolvedValue([
      {
        ...event,
        map_location: undefined,
        custom_location: { name: "Keller", city: "Bamberg" },
      },
    ])
    const { lines } = await get()
    expect(lines).toContain("LOCATION:Keller\\, Bamberg")
    expect(lines.some((l) => l.startsWith("GEO:"))).toBe(false)
  })

  it("leaves out DTEND when the event does not end after it starts", async () => {
    mockFetch.mockResolvedValue([{ ...event, end: event.start }])
    const { lines } = await get()
    expect(lines).toContain("DTSTART:20270601T160000Z")
    expect(lines.some((l) => l.startsWith("DTEND:"))).toBe(false)
  })

  it.each([
    ["", "BamBase – Veranstaltungen", {}],
    ["?category=party", "BamBase – Party", { category: "party" }],
    ["?source=community", "BamBase – Veranstaltungen – Ohne UnivIS", { source: "community" }],
  ])("%s passes the filters on and names the calendar %s", async (query, name, filters) => {
    const { lines } = await get(query)
    expect(lines).toContain(`X-WR-CALNAME:${name}`)
    expect(mockFetch).toHaveBeenCalledWith({ category: undefined, source: undefined, ...filters })
  })

  it.each(["?category=bogus", "?source=univis", "?lang=fr"])(
    "rejects %s with 400",
    async (query) => {
      const { res } = await get(query)
      expect(res.status).toBe(400)
      expect(mockFetch).not.toHaveBeenCalled()
    }
  )

  it("treats empty parameters as missing", async () => {
    const { res } = await get("?category=&source=&lang=")
    expect(res.status).toBe(200)
    expect(mockFetch).toHaveBeenCalledWith({ category: undefined, source: undefined })
  })

  it("follows `lang` over the request locale and only then drops Vary", async () => {
    const withLang = await get("?lang=en", "de")
    expect(withLang.lines).toContain("X-WR-CALNAME:BamBase – Events")
    expect(withLang.res.headers.get("Vary")).toBeNull()

    const withoutLang = await get("", "en")
    expect(withoutLang.lines).toContain("X-WR-CALNAME:BamBase – Events")
    expect(withoutLang.res.headers.get("Vary")).toBe("Accept-Language, Cookie")
  })
})
