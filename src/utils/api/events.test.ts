import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  fetchAllPublishedEventSlugs,
  fetchCalendarEvents,
  fetchEvent,
  fetchMyEvents,
  fetchOngoingOrUpcomingEvents,
  fetchUpcomingMapEvents,
} from "./events"

const mockFindMany = vi.hoisted(() => vi.fn())
const mockFindFirst = vi.hoisted(() => vi.fn())
const mockCount = vi.hoisted(() => vi.fn())

vi.mock("../prisma", () => ({
  default: {
    event: { findMany: mockFindMany, findFirst: mockFindFirst, count: mockCount },
  },
}))

beforeEach(() => {
  mockFindMany.mockReset()
  mockFindFirst.mockReset()
  mockCount.mockReset()
})

function makeRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "abc123",
    slug: "test-event",
    title: "Test Event",
    description: "A test",
    category: "other",
    start: new Date("2026-04-15T10:00:00Z"),
    end: new Date("2026-04-15T12:00:00Z"),
    organizer: "Test Org",
    externalUrl: null,
    externalId: null,
    ownerId: null,
    customLocationName: null,
    customLocationAddress: null,
    customLocationCity: null,
    ...overrides,
  }
}

const mappedSampleEvent = {
  id: "abc123",
  slug: "test-event",
  title: "Test Event",
  description: "A test",
  start: "2026-04-15T10:00:00.000Z",
  end: "2026-04-15T12:00:00.000Z",
  organizer: "Test Org",
  category: "other",
  external_url: undefined,
  external_id: undefined,
  ownerId: null,
  reports: undefined,
  map_location: undefined,
  custom_location: undefined,
}

describe("fetchEvent", () => {
  it("filters by the given slug and excludes hidden events", async () => {
    mockFindFirst.mockResolvedValue(makeRow())

    await fetchEvent("test-event")

    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: "test-event", hidden: false } })
    )
  })

  it("also finds the viewer's own hidden event", async () => {
    mockFindFirst.mockResolvedValue(makeRow())

    await fetchEvent("test-event", "user-42")

    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { slug: "test-event", OR: [{ hidden: false }, { ownerId: "user-42" }] },
      })
    )
  })

  it("filters reports to non-dismissed and includes the map location", async () => {
    mockFindFirst.mockResolvedValue(makeRow())

    await fetchEvent("test-event")

    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          reports: { where: { reviewStatus: { not: "dismissed" } }, select: { id: true } },
          mapLocation: true,
        }),
      })
    )
  })

  it("returns the mapped event", async () => {
    mockFindFirst.mockResolvedValue(makeRow())

    const result = await fetchEvent("test-event")

    expect(result).toEqual(mappedSampleEvent)
  })

  it("returns null when no event matches", async () => {
    mockFindFirst.mockResolvedValue(null)

    const result = await fetchEvent("no-such-event")

    expect(result).toEqual(null)
  })
})

describe("fetchOngoingOrUpcomingEvents", () => {
  it("sorts results by start ascending", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchOngoingOrUpcomingEvents()

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { start: "asc" } })
    )
  })

  it("uses the default limit of 100", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchOngoingOrUpcomingEvents()

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }))
  })

  it("respects a custom limit", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchOngoingOrUpcomingEvents(50)

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50 }))
  })

  it("returns mapped events from the response", async () => {
    mockFindMany.mockResolvedValue([makeRow()])

    const result = await fetchOngoingOrUpcomingEvents()

    expect(result).toEqual([mappedSampleEvent])
  })

  it("uses an OR filter combining today's events and currently-ongoing events", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchOngoingOrUpcomingEvents()

    const call = mockFindMany.mock.calls[0][0]
    expect(call.where.OR).toHaveLength(2)
    expect(call.where.OR[0].start.gte).toBeInstanceOf(Date)
    expect(call.where.OR[0].start.lte).toBeInstanceOf(Date)
    expect(call.where.OR[1].start.lte).toBeInstanceOf(Date)
    expect(call.where.OR[1].end.gte).toBeInstanceOf(Date)
  })

  it("excludes hidden events", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchOngoingOrUpcomingEvents()

    const call = mockFindMany.mock.calls[0][0]
    expect(call.where.hidden).toBe(false)
  })
})

describe("fetchUpcomingMapEvents", () => {
  it("sorts results by start ascending", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchUpcomingMapEvents()

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { start: "asc" } })
    )
  })

  it("uses the default limit of 200", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchUpcomingMapEvents()

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }))
  })

  it("respects a custom limit", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchUpcomingMapEvents(50)

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50 }))
  })

  it("filters to events where end >= now, map location is set, and not hidden", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchUpcomingMapEvents()

    const call = mockFindMany.mock.calls[0][0]
    expect(call.where.end.gte).toBeInstanceOf(Date)
    expect(call.where.mapLocationId).toEqual({ not: null })
    expect(call.where.hidden).toBe(false)
  })

  it("includes the map location", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchUpcomingMapEvents()

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ include: { mapLocation: true } })
    )
  })

  it("returns mapped events including the map location when present", async () => {
    mockFindMany.mockResolvedValue([
      makeRow({
        mapLocation: {
          id: "loc-1",
          slug: "audimax",
          name: "Audimax",
          description: null,
          lat: 49.9,
          lon: 10.9,
          category: "university",
          externalUrl: null,
          addressStreet: null,
          addressStreetNumber: null,
          addressCity: null,
          addressZip: null,
        },
      }),
    ])

    const result = await fetchUpcomingMapEvents()
    expect(result[0].map_location).toEqual(
      expect.objectContaining({ id: "loc-1", slug: "audimax", name: "Audimax" })
    )
  })
})

describe("fetchAllPublishedEventSlugs", () => {
  it("selects only the slug field", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchAllPublishedEventSlugs()

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ select: { slug: true } }))
  })

  it("uses the default limit of 500", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchAllPublishedEventSlugs()

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 500 }))
  })

  it("respects a custom limit", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchAllPublishedEventSlugs(50)

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50 }))
  })

  it("returns plain slug strings", async () => {
    mockFindMany.mockResolvedValue([{ slug: "test-event" }, { slug: "another-event" }])

    const result = await fetchAllPublishedEventSlugs()

    expect(result).toEqual(["test-event", "another-event"])
  })

  it("excludes hidden events", async () => {
    mockFindMany.mockResolvedValue([])

    await fetchAllPublishedEventSlugs()

    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { hidden: false } }))
  })
})

describe("fetchMyEvents", () => {
  it("filters by the given ownerId, sorts by start descending and paginates", async () => {
    mockFindMany.mockResolvedValue([])
    mockCount.mockResolvedValue(0)

    await fetchMyEvents("user-42", { page: 3, pageSize: 10 })

    expect(mockFindMany).toHaveBeenCalledWith({
      where: { ownerId: "user-42" },
      orderBy: { start: "desc" },
      skip: 20,
      take: 10,
    })
    expect(mockCount).toHaveBeenCalledWith({ where: { ownerId: "user-42" } })
  })

  it("matches the search term against title and organizer", async () => {
    mockFindMany.mockResolvedValue([])
    mockCount.mockResolvedValue(0)

    await fetchMyEvents("user-42", { search: "party" })

    const where = {
      ownerId: "user-42",
      OR: [
        { title: { contains: "party", mode: "insensitive" } },
        { organizer: { contains: "party", mode: "insensitive" } },
      ],
    }
    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ where }))
    expect(mockCount).toHaveBeenCalledWith({ where })
  })

  it("returns mapped events with page info", async () => {
    mockFindMany.mockResolvedValue([makeRow()])
    mockCount.mockResolvedValue(45)

    const result = await fetchMyEvents("user-42")

    expect(result).toEqual({ events: [mappedSampleEvent], total: 45, page: 1, pageCount: 3 })
  })
})

describe("fetchCalendarEvents", () => {
  const whereOf = () => mockFindMany.mock.calls[0][0].where

  it("excludes hidden events, keeps 30 days of past events, includes the map location", async () => {
    mockFindMany.mockResolvedValue([])
    await fetchCalendarEvents()

    const call = mockFindMany.mock.calls[0][0]
    expect(call).toMatchObject({ include: { mapLocation: true }, orderBy: { start: "asc" } })
    expect(call.where.hidden).toBe(false)
    const cutoff = call.where.end.gte.getTime()
    expect(Date.now() - cutoff).toBeGreaterThanOrEqual(30 * 86_400_000 - 1000)
    expect(Date.now() - cutoff).toBeLessThan(31 * 86_400_000)
    expect(call.where.OR).toBeUndefined()
    expect(call.where.externalId).toBeUndefined()
  })

  it("filters by category", async () => {
    mockFindMany.mockResolvedValue([])
    await fetchCalendarEvents({ category: "sport" })
    expect(whereOf().category).toBe("sport")
  })

  it("source univis keeps only UnivIS imports", async () => {
    mockFindMany.mockResolvedValue([])
    await fetchCalendarEvents({ source: "univis" })
    expect(whereOf().externalId).toEqual({ startsWith: "univis:" })
  })

  it("source community keeps events without an externalId", async () => {
    mockFindMany.mockResolvedValue([])
    await fetchCalendarEvents({ source: "community" })
    expect(whereOf().OR).toContainEqual({ externalId: null })
    expect(whereOf().OR).toContainEqual({ NOT: { externalId: { startsWith: "univis:" } } })
  })
})
