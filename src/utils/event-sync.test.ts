import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockGetCalendar = vi.hoisted(() => vi.fn())
vi.mock("univis-api", () => ({
  UnivISClient: class {
    getCalendar = mockGetCalendar
  },
}))

const mockFindMany = vi.hoisted(() => vi.fn())
const mockFindUnique = vi.hoisted(() => vi.fn())
const mockUpdate = vi.hoisted(() => vi.fn())
const mockCreate = vi.hoisted(() => vi.fn())
const mockDeleteMany = vi.hoisted(() => vi.fn())
vi.mock("./prisma", () => ({
  default: {
    event: {
      findMany: mockFindMany,
      findUnique: mockFindUnique,
      update: mockUpdate,
      create: mockCreate,
      deleteMany: mockDeleteMany,
    },
  },
}))

import { syncUnivisEvents, weeklyDates } from "./event-sync"
import { baseLogger } from "@/utils/logger"

function makeUnivisEvent(overrides: Record<string, unknown> = {}) {
  return {
    _key: "123",
    title: "Vorlesung Mathematik",
    startdate: "2026-08-20",
    enddate: "2026-08-20",
    starttime: "10:00:00",
    endtime: "12:00:00",
    orgname: "Fakultät WIAI",
    description: "Beschreibung",
    url: "https://univis.example/123",
    ...overrides,
  }
}

beforeEach(() => {
  mockGetCalendar.mockReset()
  mockFindMany.mockReset().mockResolvedValue([])
  mockFindUnique.mockReset().mockResolvedValue(null)
  mockUpdate.mockReset().mockResolvedValue({})
  mockCreate.mockReset().mockResolvedValue({})
  mockDeleteMany.mockReset().mockResolvedValue(undefined)
  vi.spyOn(baseLogger, "warn").mockImplementation(() => {})
  vi.spyOn(baseLogger, "error").mockImplementation(() => {})
})

describe("syncUnivisEvents", () => {
  it("throws when fetching the UniVis calendar fails", async () => {
    mockGetCalendar.mockRejectedValue(new Error("timeout"))

    await expect(syncUnivisEvents()).rejects.toThrow(/timeout/)

    expect(baseLogger.error).toHaveBeenCalledWith(
      { err: expect.objectContaining({ message: "timeout" }) },
      "external API request failed"
    )
  })

  it("resolves without throwing when the fetch succeeds", async () => {
    mockGetCalendar.mockResolvedValue([])

    await expect(syncUnivisEvents()).resolves.toBeUndefined()
  })

  it("skips events missing required fields without creating or updating anything", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent({ title: "" })])

    await syncUnivisEvents()

    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(baseLogger.warn).toHaveBeenCalledWith(
      { externalId: expect.any(String) },
      "event skipped, missing required fields"
    )
  })

  it("creates a new event with a slug derived from the title when no existing match is found", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent()])

    await syncUnivisEvents()

    expect(mockCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: "Vorlesung Mathematik",
        category: "university",
        externalId: "univis:123",
        organizer: "Fakultät WIAI",
        slug: "vorlesung-mathematik",
      }),
    })
  })

  it("retries with a discriminated slug when the create hits the unique index", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent()])
    mockCreate.mockRejectedValueOnce(
      Object.assign(new Error("duplicate slug"), { code: "P2002", meta: { target: ["slug"] } })
    )

    await syncUnivisEvents()

    expect(mockCreate.mock.calls[0][0].data.slug).toBe("vorlesung-mathematik")
    expect(mockCreate.mock.calls[1][0].data.slug).toMatch(/^vorlesung-mathematik-[a-z0-9]{4}$/)
  })

  it("updates an existing, non-hidden event that matches by externalId", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent()])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:123", hidden: false }])

    await syncUnivisEvents()

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "evt-1" },
      data: expect.objectContaining({ externalId: "univis:123" }),
    })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it("does not update a matching event that has been hidden", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent()])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:123", hidden: true }])

    await syncUnivisEvents()

    expect(mockUpdate).not.toHaveBeenCalled()
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it("does not delete a hidden event as stale even though it was not seen in this run", async () => {
    mockGetCalendar.mockResolvedValue([])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:999", hidden: true }])

    await syncUnivisEvents()

    expect(mockDeleteMany).not.toHaveBeenCalled()
  })

  it("logs and continues (without throwing) when updating an event fails", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent()])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:123", hidden: false }])
    mockUpdate.mockRejectedValue(new Error("db unavailable"))

    await expect(syncUnivisEvents()).resolves.toBeUndefined()

    expect(baseLogger.error).toHaveBeenCalledWith(
      { err: expect.objectContaining({ message: "db unavailable" }), externalId: "univis:123" },
      "event update failed"
    )
  })

  it("logs and continues (without throwing) when creating an event fails", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent()])
    mockCreate.mockRejectedValue(new Error("db unavailable"))

    await expect(syncUnivisEvents()).resolves.toBeUndefined()

    expect(baseLogger.error).toHaveBeenCalledWith(
      { err: expect.objectContaining({ message: "db unavailable" }), externalId: "univis:123" },
      "event create failed"
    )
  })

  it("deletes non-hidden events that previously synced from UniVis but were not seen this run", async () => {
    mockGetCalendar.mockResolvedValue([])
    mockFindMany.mockResolvedValue([
      { id: "evt-1", externalId: "univis:111", hidden: false },
      { id: "evt-2", externalId: "univis:222", hidden: false },
    ])

    await syncUnivisEvents()

    expect(mockDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["evt-1", "evt-2"] } },
    })
  })

  it("does not delete events that were seen again in this run", async () => {
    mockGetCalendar.mockResolvedValue([makeUnivisEvent()])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:123", hidden: false }])

    await syncUnivisEvents()

    expect(mockDeleteMany).not.toHaveBeenCalled()
  })
})

describe("weeklyDates", () => {
  const series = (overrides: Record<string, unknown>) =>
    makeUnivisEvent(overrides) as Parameters<typeof weeklyDates>[0]

  it("lists the weekdays of the series within the window, without excluded dates", () => {
    const event = series({
      repeat: "w1 3",
      startdate: "2026-10-14",
      enddate: "2027-02-03",
      excludes: { exclude: "2026-12-30" },
    })
    expect(weeklyDates(event, "2026-12-20", "2027-01-20")).toEqual([
      "2026-12-23",
      "2027-01-06",
      "2027-01-13",
      "2027-01-20",
    ])
  })

  it("counts every other week from the Monday of the first week", () => {
    // Starts on a Thursday, thus the first week has no Monday date.
    const event = series({ repeat: "w2 1,4", startdate: "2026-12-10", enddate: "2026-12-31" })
    expect(weeklyDates(event, "2026-12-01", "2027-01-31")).toEqual([
      "2026-12-10",
      "2026-12-21",
      "2026-12-24",
    ])
  })

  it("accepts a list of excluded dates", () => {
    const event = series({
      repeat: "w1 5",
      startdate: "2026-12-18",
      enddate: "2027-01-08",
      excludes: { exclude: ["2026-12-25", "2027-01-01"] },
    })
    expect(weeklyDates(event, "2026-12-01", "2027-01-31")).toEqual(["2026-12-18", "2027-01-08"])
  })

  it("returns null for a repeat format other than weekly", () => {
    expect(weeklyDates(series({ repeat: "bd 1,2,3" }), "2026-01-01", "2027-01-01")).toBeNull()
  })

  it("returns null for an unreadable date", () => {
    const event = series({ repeat: "w1 3", startdate: "14.10.2026", enddate: "2027-02-03" })
    expect(weeklyDates(event, "2026-01-01", "2027-01-01")).toBeNull()
  })
})

describe("syncUnivisEvents with a series", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const series = makeUnivisEvent({ repeat: "w1 3", startdate: "2026-10-14", enddate: "2027-01-06" })

  it("creates one event per date and deletes the old semester-long event as stale", async () => {
    mockGetCalendar.mockResolvedValue([series])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:123", hidden: false }])

    await syncUnivisEvents()

    const created = mockCreate.mock.calls.map(([{ data }]) => data)
    expect(created.map((d) => d.externalId)).toEqual([
      "univis:123:2026-12-23",
      "univis:123:2026-12-30",
      "univis:123:2027-01-06",
    ])
    for (const d of created) expect(d.end.getTime() - d.start.getTime()).toBe(2 * 3_600_000)
    expect(mockDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ["evt-1"] } } })
  })

  it("keeps a series hidden that a moderator hid before it was split", async () => {
    mockGetCalendar.mockResolvedValue([series])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:123", hidden: true }])

    await syncUnivisEvents()

    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockDeleteMany).not.toHaveBeenCalled()
  })

  it("syncs a series with an unsupported repeat format as one event", async () => {
    mockGetCalendar.mockResolvedValue([{ ...series, repeat: "bd 1,2,3" }])
    mockFindMany.mockResolvedValue([{ id: "evt-1", externalId: "univis:123", hidden: false }])

    await syncUnivisEvents()

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "evt-1" },
      data: expect.objectContaining({ externalId: "univis:123" }),
    })
    expect(mockDeleteMany).not.toHaveBeenCalled()
    expect(baseLogger.warn).toHaveBeenCalledWith(
      { externalId: "univis:123", repeat: "bd 1,2,3" },
      "unsupported repeat, synced as one event"
    )
  })

  it("ends a meeting past midnight on the next day", async () => {
    mockGetCalendar.mockResolvedValue([{ ...series, starttime: "22:00", endtime: "01:00" }])

    await syncUnivisEvents()

    const created = mockCreate.mock.calls.map(([{ data }]) => data)
    expect(created).toHaveLength(3)
    for (const d of created) expect(d.end.getTime() - d.start.getTime()).toBe(3 * 3_600_000)
  })

  it("matches the existing events from midnight, thus a date that ended today is updated", async () => {
    mockGetCalendar.mockResolvedValue([])

    await syncUnivisEvents()

    const midnight = new Date("2026-12-20T12:00:00Z")
    midnight.setHours(0, 0, 0, 0)
    expect(mockFindMany.mock.calls[0][0].where.end).toEqual({ gte: midnight })
  })
})
