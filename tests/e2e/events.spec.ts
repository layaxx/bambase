import { type Page } from "@playwright/test"
import { AUTH_FILE } from "../../playwright.config"
import { EVENT_END, EVENT_START, expect, test } from "./fixtures"

// An event from the seed data. It has no owner (ownerId is null), thus the seed user is
// never its owner and the tests can use it for assertions about a different user.
const SEEDED_EVENT_URL = "/event/offene-sozialberatung"

test.use({ storageState: AUTH_FILE })

// ─── Helpers ───────────────────────────────────────────────────────────────

function uniqueTitle() {
  return `E2E Test Event ${Date.now()}`
}

/** The value format of a datetime-local input: YYYY-MM-DDTHH:mm */
const INVALID_START = "2099-12-01T20:00" // start after end (invalid)
const INVALID_END = "2099-12-01T18:00"

/**
 * The /events page shows the events on more than one page, sorted by start date, earliest
 * first. EVENT_START (2099) comes after each other event, thus a new test event is on the
 * last page and not on the first page.
 */
async function goToLastEventsPage(page: Page) {
  const lastPageLink = page.locator(".join a.join-item", { hasText: /^\d+$/ }).last()
  if (await lastPageLink.count()) await lastPageLink.click()
}

// ─── Tests ─────────────────────────────────────────────────────────────────

test("create event with valid dates and redirect to detail page", async ({ page, listings }) => {
  const title = uniqueTitle()
  await listings.createEvent(title)

  await expect(page.getByRole("heading", { level: 1 })).toContainText(title)
  await expect(page).toHaveURL(/\/event\/[a-z0-9-]+$/)
})

test("create event with start after end shows validation error", async ({ page }) => {
  await page.goto("/event/new")
  await page.fill("#title", uniqueTitle())
  await page.fill("#organizer", "E2E Organizer")
  await page.fill("#start", INVALID_START)
  await page.fill("#end", INVALID_END)
  await page.fill("#description", "This should fail validation.")
  await page.click('button[type="submit"]')

  // The server makes sure that start is before end, and gives an error.
  await expect(page.locator(".alert-error, .text-error")).toBeVisible()
  await expect(page).toHaveURL(/event\/new\??.*/)
})

test("event detail shows owner controls (Edit, Delete) for creator", async ({ page, listings }) => {
  const title = uniqueTitle()
  await listings.createEvent(title)

  await expect(page.getByRole("link", { name: "Bearbeiten" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Löschen" })).toBeVisible()
})

test("edit event updates title and detail page reflects change", async ({ page, listings }) => {
  const title = uniqueTitle()
  const updatedTitle = `${title} (updated)`
  const eventUrl = await listings.createEvent(title)

  await page.getByRole("link", { name: "Bearbeiten" }).click()
  await expect(page).toHaveURL(/\/event\/.+\/edit$/)

  await page.fill("#title", updatedTitle)
  await page.click('button[type="submit"]')
  await expect(page).toHaveURL(eventUrl)

  await expect(page.getByRole("heading", { level: 1 })).toContainText(updatedTitle)
})

test("edit event — datetime fields are pre-populated correctly", async ({ page, listings }) => {
  const title = uniqueTitle()
  await listings.createEvent(title)

  await page.getByRole("link", { name: "Bearbeiten" }).click()
  await expect(page).toHaveURL(/\/event\/.+\/edit$/)

  const startValue = await page.locator("#start").inputValue()
  const endValue = await page.locator("#end").inputValue()

  expect(startValue).toBe(EVENT_START)
  expect(endValue).toBe(EVENT_END)
})

test("delete event redirects to /account/events and removes it from the list", async ({
  page,
  listings,
}) => {
  const title = uniqueTitle()
  await listings.createEvent(title)

  await page.getByRole("button", { name: "Löschen" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click()

  await expect(page).toHaveURL("/account/events")
  await expect(page.locator("body")).not.toContainText(title)
})

test("no owner controls for non-owner authenticated user", async ({ page }) => {
  await page.goto(SEEDED_EVENT_URL)

  await expect(page.getByRole("button", { name: "Veranstaltung melden" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Löschen" })).not.toBeVisible()
})

test("create event without required fields stays on /event/new (browser validation)", async ({
  page,
}) => {
  await page.goto("/event/new")
  await page.click('button[type="submit"]')
  // The validation of the browser for a required field keeps the page open.
  await expect(page).toHaveURL("/event/new")
})

test("event draft is cleared when navigating away without submitting", async ({ page }) => {
  await page.goto("/event/new")
  await page.fill("#title", "Draft that should be discarded")

  // Go to a different page with a link and not with a submit. This starts pagehide, which
  // deletes the draft.
  await page.getByRole("link", { name: "Alle Veranstaltungen" }).click()
  await expect(page).toHaveURL("/events")

  // Open the form again. The draft in sessionStorage must be gone.
  await page.goto("/event/new")
  const titleValue = await page.locator("#title").inputValue()
  expect(titleValue).toBe("")
})

// ─── Privilege escalation ───────────────────────────────────────────────────

/**
 * A plain <form action={actions.x.y}> sends an Astro Action as a POST to the URL of the
 * current page, with the query parameter `?_action=x.y`. The action handler itself
 * (src/actions/events.ts) checks the ownership and throws ActionError({ code: "FORBIDDEN" }),
 * which Astro sends as HTTP 403. Each request needs an Origin or Referer header with the
 * origin of the app. Without it, the CSRF protection of Astro rejects the request before the
 * handler starts.
 */
test.describe("Ownership enforcement — events", () => {
  let eventId: string

  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: AUTH_FILE })
    const pg = await ctx.newPage()
    await pg.goto(SEEDED_EVENT_URL)
    // For a viewer who is not the owner, the report modal has the id of the event in a
    // hidden input.
    eventId = await pg.locator('input[name="target_id"]').inputValue()
    await ctx.close()
    expect(eventId).toBeTruthy()
  })

  function sameOriginHeaders(page: Page) {
    const origin = new URL(page.url()).origin
    return { Origin: origin, Referer: `${origin}${SEEDED_EVENT_URL}` }
  }

  test("cannot delete another user's event — events.delete returns FORBIDDEN", async ({ page }) => {
    await page.goto(SEEDED_EVENT_URL)
    const res = await page.request.post(`${SEEDED_EVENT_URL}?_action=events.delete`, {
      form: { id: eventId },
      headers: sameOriginHeaders(page),
    })
    expect(res.status()).toBe(403)
  })

  test("cannot update another user's event — events.update returns FORBIDDEN", async ({ page }) => {
    await page.goto(SEEDED_EVENT_URL)
    const res = await page.request.post(`${SEEDED_EVENT_URL}?_action=events.update`, {
      form: {
        id: eventId,
        title: "Hijacked title",
        organizer: "Hijacked Org",
        description: "hijack attempt",
        start: "2099-12-01T18:00",
        end: "2099-12-01T20:00",
      },
      headers: sameOriginHeaders(page),
    })
    expect(res.status()).toBe(403)
  })
})

// ─── Location variant tests ────────────────────────────────────────────────

test("create event with no location — EventLocation section is not rendered", async ({
  page,
  listings,
}) => {
  const title = uniqueTitle()
  // location_type has the default value "none". Do not change it.
  await listings.createEvent(title)

  await expect(page.getByRole("heading", { level: 1 })).toContainText(title)
  // The page renders EventLocation only for an event with a location, thus the "Ort" label
  // must be absent.
  await expect(page.locator("dt").filter({ hasText: "Ort" })).toHaveCount(0)
})

test("create event with map location (linked) — location name appears on detail page", async ({
  page,
  listings,
}) => {
  const title = uniqueTitle()
  let firstOptionText: string | null = null
  await listings.createEvent(title, async () => {
    // The linked location type makes the map location dropdown visible.
    await page.click('input[name="location_type"][value="linked"]')
    await page.locator("#linked-location-section").waitFor({ state: "visible" })

    // Select the first true location. The option at index 0 is the empty placeholder.
    const locationSelect = page.locator('select[name="map_location_id"]')
    firstOptionText = await locationSelect.locator("option").nth(1).textContent()
    await locationSelect.selectOption({ index: 1 })
  })

  await expect(page.getByRole("heading", { level: 1 })).toContainText(title)
  // The label of an option has the format "Location Name · City". Use only the name.
  const locationName = (firstOptionText ?? "").split(" · ")[0].trim()
  await expect(page.locator("body")).toContainText(locationName)
})

test("create event with custom location — custom name appears on detail page", async ({
  page,
  listings,
}) => {
  const title = uniqueTitle()
  await listings.createEvent(title, async () => {
    // The custom location type makes the custom fields visible.
    await page.click('input[name="location_type"][value="custom"]')
    await page.locator("#custom-location-section").waitFor({ state: "visible" })

    await page.fill('input[name="custom_location_name"]', "E2E Test Venue")
    await page.fill('input[name="custom_location_address"]', "Teststraße 1")
    await page.fill('input[name="custom_location_city"]', "Bamberg")
  })

  await expect(page.getByRole("heading", { level: 1 })).toContainText(title)
  await expect(page.locator("body")).toContainText("E2E Test Venue")
})

test("created event appears on the /events listing page", async ({ page, listings }) => {
  const title = uniqueTitle()
  await listings.createEvent(title)

  await page.goto("/events")
  await goToLastEventsPage(page)
  await expect(page.locator("body")).toContainText(title)
})

test("events.ics serves an iCal feed and rejects unknown filters", async ({
  request,
  listings,
}) => {
  // A new event has no externalId (NULL), which the community feed must keep. Unlike the
  // seed data, it lies in the future however old the seed is.
  const title = uniqueTitle()
  await listings.createEvent(title)

  const res = await request.get("/events.ics")
  expect(res.status()).toBe(200)
  expect(res.headers()["content-type"]).toContain("text/calendar")
  const body = await res.text()
  expect(body).toMatch(/^BEGIN:VCALENDAR\r\n/)
  expect(body).toContain(`SUMMARY:${title}`)
  expect(await (await request.get("/events.ics?source=community")).text()).toContain(
    `SUMMARY:${title}`
  )

  expect((await request.get("/events.ics?category=bogus")).status()).toBe(400)

  // Calendar servers send no cookie: `lang` picks the language, and no cookie is set.
  const en = await request.get("/events.ics?lang=en", { headers: { Cookie: "" } })
  expect(await en.text()).toContain("X-WR-CALNAME:BamBase – Events")
  expect(en.headers()["set-cookie"]).toBeUndefined()
})

test("subscribe menu links to the feed of the active category", async ({ page }) => {
  await page.goto("/events?category=party")
  await page.locator("summary", { hasText: "Abonnieren" }).click()
  const menu = page.locator(".dropdown-content", { has: page.locator("#feed-univis") })

  // Role queries skip hidden elements, thus these always find the visible panel's links.
  const appLink = menu.getByRole("link", { name: /Apple, Outlook/ })
  const googleLink = menu.getByRole("link", { name: "Google Kalender" })
  await expect(appLink).toHaveAttribute(
    "href",
    /^webcal:\/\/[^/]+\/events\.ics\?lang=de&category=party$/
  )
  await expect(googleLink).toHaveAttribute(
    "href",
    /^https:\/\/calendar\.google\.com\/calendar\/r\?cid=webcal%3A%2F%2F.+%3Flang%3Dde%26category%3Dparty$/
  )
  await expect(menu.getByText("der Kategorie „Party“ aus allen Quellen")).toBeVisible()

  await menu.getByLabel("Termine aus UnivIS einbeziehen").uncheck()
  await expect(appLink).toHaveAttribute("href", /\?lang=de&category=party&source=community$/)
  await expect(googleLink).toHaveAttribute("href", /%26source%3Dcommunity$/)
  await expect(menu.getByText("der Kategorie „Party“ ohne UnivIS")).toBeVisible()
})
