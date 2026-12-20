import type { APIRoute } from "astro"
import {
  EVENT_CATEGORIES,
  EVENT_SOURCES,
  fetchCalendarEvents,
  type Event,
  type EventCategory,
  type EventSource,
} from "@/utils/api/events"
import { escapeText, toIcs, toIcsDate } from "@/utils/ical"
import { formatAddress } from "@/utils/map"
import { SUPPORTED_LOCALES, useTranslations, type Locale } from "@/i18n/translations"

function locationText(event: Event): string | undefined {
  const map = event.map_location
  if (map) return [map.name, formatAddress(map.address)].filter(Boolean).join(", ")
  const custom = event.custom_location
  return custom && [custom.name, custom.address, custom.city].filter(Boolean).join(", ")
}

/** Reads an optional query param; `null` means an unknown value. */
function param<T extends string>(
  url: URL,
  name: string,
  allowed: readonly T[]
): T | undefined | null {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === "") return undefined
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : null
}

export const GET: APIRoute = async ({ url, locals }) => {
  // An unknown filter value would silently give subscribers every event, thus it is an error.
  const category = param<EventCategory>(url, "category", EVENT_CATEGORIES)
  const source = param<EventSource>(url, "source", EVENT_SOURCES)
  // Calendar servers send no cookie or Accept-Language, thus the subscribe links carry `lang`.
  const lang = param<Locale>(url, "lang", SUPPORTED_LOCALES)
  if (category === null || source === null || lang === null) {
    return new Response("Unknown category, source or lang", { status: 400 })
  }

  const t = useTranslations(lang ?? locals.locale)
  const events = await fetchCalendarEvents({ category, source })
  const now = toIcsDate(new Date())

  const name = ["BamBase", category ? t.events.categories[category] : t.events.pageTitle]
  if (source === "community") name.push(t.events.subscribeCommunity)

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//BamBase//Events//EN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name.join(" – "))}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
    "X-PUBLISHED-TTL:PT6H",
  ]

  for (const event of events) {
    const eventUrl = `${url.origin}/event/${encodeURIComponent(event.slug)}`
    const location = locationText(event)
    const start = new Date(event.start)
    const end = new Date(event.end)
    lines.push(
      "BEGIN:VEVENT",
      `UID:${event.id}@${url.hostname}`,
      `DTSTAMP:${now}`,
      `DTSTART:${toIcsDate(start)}`,
      // Synced UnivIS events may end before they start, which clients reject; RFC 5545 allows no DTEND.
      ...(end > start ? [`DTEND:${toIcsDate(end)}`] : []),
      `SUMMARY:${escapeText(event.title)}`,
      `DESCRIPTION:${escapeText(`${event.description}\n\n${event.organizer}\n${eventUrl}`)}`,
      `URL:${eventUrl}`,
      `CATEGORIES:${escapeText(t.events.categories[event.category])}`
    )
    if (location) lines.push(`LOCATION:${escapeText(location)}`)
    if (event.map_location) lines.push(`GEO:${event.map_location.lat};${event.map_location.lon}`)
    lines.push("END:VEVENT")
  }
  lines.push("END:VCALENDAR")

  return new Response(toIcs(lines), {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Cache-Control": "public, max-age=900, stale-while-revalidate=3600",
      // Without `lang`, the translated calendar name and categories follow the request.
      ...(lang ? {} : { Vary: "Accept-Language, Cookie" }),
    },
  })
}
