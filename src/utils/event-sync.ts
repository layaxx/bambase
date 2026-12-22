import { UnivISClient } from "univis-api"
import { decode } from "he"
import removeMd from "remove-markdown"
import { EventCategory } from "@/generated/prisma/enums"
import prisma from "./prisma"
import { createWithUniqueSlug } from "./slugify"
import { errorMessage } from "./error-message"
import { baseLogger } from "./logger"
import { UNIVIS_PREFIX } from "./api/events"

const log = baseLogger.child({ job: "event-sync" })

function parse(str: string): string {
  const decoded = decode(str)
  const linkReplaced = decoded.replace(/\[(https?:\/\/\S+)\]\s+\1(?=\s|$)/g, "$1")
  const noMarkdown = removeMd(linkReplaced)

  return noMarkdown
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

const client = new UnivISClient({ domain: "univis.uni-bamberg.de" })

function parseTime(time: string): [number, number, number] {
  const [h = 0, m = 0, s = 0] = time.split(":").map((n) => parseInt(n, 10) || 0)
  return [h, m, s]
}

function toDateTime(date: string, time: string): Date {
  const result = new Date(date)
  result.setHours(...parseTime(time))
  return result
}

type UnivisEvent = Awaited<ReturnType<typeof client.getCalendar>>[number] & {
  // Present in the API response but missing from the univis-api types.
  excludes?: { exclude?: string | string[] }
}

type SyncResult = "created" | "updated" | "skipped"

const DAY = 86_400_000

/**
 * UnivIS sends a lecture series as one entry spanning the semester, e.g. `repeat: "w1 3"` is every
 * week on Wednesday (0 = Sunday), `w2` every other week. Returns the dates of the series within
 * [from, to] without its excluded dates, or `null` for a repeat format other than weekly or an
 * unreadable date.
 */
export function weeklyDates(event: UnivisEvent, from: string, to: string): string[] | null {
  const match = /^w([1-9]\d*) ([0-6](?:,[0-6])*)$/.exec(event.repeat ?? "")
  if (!match) return null
  const every = Number(match[1])
  const weekdays = new Set(match[2].split(",").map(Number))
  const excluded = new Set([event.excludes?.exclude ?? []].flat())
  // Weeks count from the Monday of the first week, as in a timetable.
  const first = Date.parse(event.startdate)
  const firstMonday = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY
  const last = Math.min(Date.parse(event.enddate), Date.parse(to))
  if (Number.isNaN(first + last)) return null
  const dates: string[] = []
  for (let t = Math.max(first, Date.parse(from)); t <= last; t += DAY) {
    const date = new Date(t).toISOString().slice(0, 10)
    const week = Math.floor((t - firstMonday) / (7 * DAY))
    if (weekdays.has(new Date(t).getUTCDay()) && week % every === 0 && !excluded.has(date))
      dates.push(date)
  }
  return dates
}

export async function syncUnivisEvents() {
  const now = new Date()
  const windowEnd = new Date(now)
  windowEnd.setMonth(windowEnd.getMonth() + 2)

  const start = now.toISOString().split("T")[0]
  const end = windowEnd.toISOString().split("T")[0]

  log.info({ start, end }, "event sync started")

  let univisEvents: UnivisEvent[]

  try {
    univisEvents = await client.getCalendar({ start, end })
  } catch (error) {
    const message = errorMessage(error)
    log.error({ err: error }, "external API request failed")
    throw new Error(`Failed to fetch from UniVis: ${message}`, { cause: error })
  }

  log.debug({ count: univisEvents.length }, "events received")

  // From midnight, as the window includes today: a date that ended this morning is still matched.
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const existing = await prisma.event.findMany({
    where: {
      externalId: { startsWith: UNIVIS_PREFIX },
      end: { gte: today },
    },
    select: { id: true, externalId: true, hidden: true },
    take: 5000,
  })

  const existingMap = new Map(existing.map((e) => [e.externalId as string, e]))

  const seenIds = new Set<string>()

  async function upsert(
    event: UnivisEvent,
    externalId: string,
    startdate: string,
    enddate: string
  ): Promise<SyncResult> {
    seenIds.add(externalId)

    const organizer = parse(event.orgname)

    const startsAt = toDateTime(startdate, event.starttime)
    const endsAt = toDateTime(enddate, event.endtime)
    // A meeting from 22:00 to 01:00 ends on the next day.
    if (startdate === enddate && endsAt < startsAt) endsAt.setDate(endsAt.getDate() + 1)

    const data = {
      title: parse(event.title) || `Veranstaltung von ${organizer}`,
      description: parse(event.description ?? "") || `Veranstaltung von ${organizer}`,
      category: EventCategory.university,
      start: startsAt,
      end: endsAt,
      organizer,
      externalId,
      externalUrl: event.url ?? undefined,
    }

    const match = existingMap.get(externalId)

    if (match) {
      if (match.hidden) return "skipped"

      try {
        await prisma.event.update({ where: { id: match.id }, data })
        return "updated"
      } catch (error) {
        log.error({ err: error, externalId }, "event update failed")
        return "skipped"
      }
    }

    try {
      await createWithUniqueSlug(data.title, (slug) =>
        prisma.event.create({ data: { ...data, slug } })
      )
      return "created"
    } catch (error) {
      log.error({ err: error, externalId }, "event create failed")
      return "skipped"
    }
  }

  const results = await Promise.all(
    univisEvents.flatMap((event): (SyncResult | Promise<SyncResult>)[] => {
      const externalId = `${UNIVIS_PREFIX}${event._key}`

      if (
        !event.title ||
        !event.startdate ||
        !event.enddate ||
        !event.starttime ||
        !event.endtime
      ) {
        log.warn({ externalId }, "event skipped, missing required fields")
        return ["skipped"]
      }

      if (!event.repeat) return [upsert(event, externalId, event.startdate, event.enddate)]

      // A series hidden before it was split into its dates stays hidden.
      if (existingMap.get(externalId)?.hidden) return ["skipped"]

      const dates = weeklyDates(event, start, end)
      if (!dates) {
        // One long event beats a deleted one.
        log.warn({ externalId, repeat: event.repeat }, "unsupported repeat, synced as one event")
        return [upsert(event, externalId, event.startdate, event.enddate)]
      }
      return dates.map((date) => upsert(event, `${externalId}:${date}`, date, date))
    })
  )

  const created = results.filter((r) => r === "created").length
  const updated = results.filter((r) => r === "updated").length
  const skipped = results.filter((r) => r === "skipped").length

  const stale = [...existingMap.entries()].filter(
    ([extId, event]) => !seenIds.has(extId) && !event.hidden
  )
  if (stale.length > 0) {
    await prisma.event.deleteMany({ where: { id: { in: stale.map(([, event]) => event.id) } } })
  }
  const deleted = stale.length

  log.info({ created, updated, deleted, skipped }, "event sync completed")
}
