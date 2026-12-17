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

export async function syncUnivisEvents() {
  const now = new Date()
  const windowEnd = new Date(now)
  windowEnd.setMonth(windowEnd.getMonth() + 2)

  const start = now.toISOString().split("T")[0]
  const end = windowEnd.toISOString().split("T")[0]

  log.info({ start, end }, "event sync started")

  let univisEvents: Awaited<ReturnType<typeof client.getCalendar>>

  try {
    univisEvents = await client.getCalendar({ start, end })
  } catch (error) {
    const message = errorMessage(error)
    log.error({ err: error }, "external API request failed")
    throw new Error(`Failed to fetch from UniVis: ${message}`, { cause: error })
  }

  log.debug({ count: univisEvents.length }, "events received")

  const existing = await prisma.event.findMany({
    where: {
      externalId: { startsWith: UNIVIS_PREFIX },
      end: { gte: now },
    },
    select: { id: true, externalId: true, hidden: true },
    take: 5000,
  })

  const existingMap = new Map(existing.map((e) => [e.externalId as string, e]))

  const seenIds = new Set<string>()

  const results = await Promise.all(
    univisEvents.map(async (event) => {
      const externalId = `${UNIVIS_PREFIX}${event._key}`

      if (
        !event.title ||
        !event.startdate ||
        !event.enddate ||
        !event.starttime ||
        !event.endtime
      ) {
        log.warn({ externalId }, "event skipped, missing required fields")
        return "skipped"
      }

      seenIds.add(externalId)

      const organizer = parse(event.orgname)

      const data = {
        title: parse(event.title) || `Veranstaltung von ${organizer}`,
        description: parse(event.description ?? "") || `Veranstaltung von ${organizer}`,
        category: EventCategory.university,
        start: toDateTime(event.startdate, event.starttime),
        end: toDateTime(event.enddate, event.endtime),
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
