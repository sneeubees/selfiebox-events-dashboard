import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const eventEntry = v.object({
  id: v.string(),
  text: v.string(),
  user: v.string(),
  date: v.string(),
});

const eventFile = v.object({
  id: v.string(),
  name: v.string(),
  type: v.string(),
  size: v.string(),
});

const bookingFormData = v.object({
  product: v.string(),
  customerType: v.string(),
  eventName: v.optional(v.string()),
  companyName: v.optional(v.string()),
  contactPerson: v.string(),
  cell: v.string(),
  email: v.string(),
  eventDate: v.string(),
  region: v.string(),
  address: v.string(),
  addressPlaceId: v.optional(v.string()),
  addressLat: v.optional(v.union(v.number(), v.null())),
  addressLng: v.optional(v.union(v.number(), v.null())),
  pointOfContactName: v.string(),
  pointOfContactNumber: v.string(),
  setupTime: v.optional(v.string()),
  eventStartTime: v.string(),
  eventFinishTime: v.string(),
  durationHours: v.string(),
  optionalExtras: v.array(v.string()),
  designYourself: v.string(),
  notes: v.string(),
  acceptedTerms: v.boolean(),
});

export default defineSchema({
  users: defineTable({
    clerkId: v.string(),
    email: v.string(),
    firstName: v.string(),
    surname: v.string(),
    fullName: v.string(),
    designation: v.string(),
    role: v.union(v.literal("admin"), v.literal("manager"), v.literal("user")),
    profilePic: v.optional(v.string()),
    theme: v.optional(v.union(v.literal("light"), v.literal("dark"))),
    assignedBranches: v.optional(v.array(v.string())),
    monthOrder: v.optional(v.array(v.string())),
    columnOrderAfterPayment: v.optional(v.array(v.string())),
    logisticsDayOrders: v.optional(v.record(v.string(), v.array(v.string()))),
    isApproved: v.boolean(),
    isActive: v.boolean(),
    lastSignInAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_clerk_id", ["clerkId"])
    .index("by_email", ["email"]),
  workspaces: defineTable({
    year: v.number(),
    name: v.string(),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_year", ["year"]),
  events: defineTable({
    eventKey: v.string(),
    workspaceYear: v.number(),
    name: v.string(),
    eventTitle: v.optional(v.string()),
    duplicatedFromEventKey: v.optional(v.string()),
    duplicatedFromEventName: v.optional(v.string()),
    date: v.optional(v.string()),
    draftMonth: v.optional(v.string()),
    hours: v.optional(v.string()),
    time: v.optional(v.string()),
    branch: v.array(v.string()),
    products: v.array(v.string()),
    // Per-product quantity (1-9), keyed by the same abbreviation used in
    // `products`. Only entries for qty > 1 are meaningful for display -
    // absence means qty 1. Kept separate from `products` (rather than
    // duplicating array entries) since other code assumes that array is a
    // deduplicated set (e.g. the product-rename remap uses `new Set(...)`).
    productQuantities: v.optional(v.record(v.string(), v.number())),
    status: v.optional(v.string()),
    // "Digital Only" tick - highlights the products cell when on.
    digitalOnly: v.optional(v.boolean()),
    location: v.optional(v.string()),
    locationPlaceId: v.optional(v.string()),
    locationLat: v.optional(v.number()),
    locationLng: v.optional(v.number()),
    paymentStatus: v.optional(v.string()),
    accounts: v.optional(v.string()),
    quoteNumber: v.optional(v.string()),
    invoiceNumber: v.optional(v.string()),
    exVatAuto: v.optional(v.union(v.number(), v.string())),
    vinyl: v.optional(v.string()),
    gsAi: v.optional(v.string()),
    imagesSent: v.optional(v.string()),
    snappic: v.optional(v.string()),
    attendants: v.array(v.string()),
    exVat: v.optional(v.union(v.number(), v.string())),
    packageOnly: v.optional(v.string()),
    notes: v.optional(v.string()),
    customFields: v.optional(v.record(v.string(), v.union(v.string(), v.array(v.string())))),
    updates: v.array(eventEntry),
    files: v.array(eventFile),
    activity: v.array(eventEntry),
    createdByUserId: v.optional(v.id("users")),
    // Stamped once, the first time status moves away from "Web Request" -
    // never overwritten again. Drives the dashboard's new-request row
    // highlight + avatar swap (see events.js upsert()).
    firstStatusChangeByUserId: v.optional(v.id("users")),
    // Structured status history: {status, at} appended on every status change
    // (from Jul 2026). Booking build-up stats read this first, falling back to
    // activity-log text for older events.
    statusTimeline: v.optional(v.array(v.object({ status: v.string(), at: v.number() }))),
    // True only for the event line item the website's own quote form created
    // (websiteQuotes.js:submitWebsiteQuote), stamped once at insert. NOT part
    // of events.js:upsert's payload, so - like firstStatusChangeByUserId
    // above - Convex's shallow patch() merge leaves it untouched on every
    // later board save. Deliberately NOT derived from event.activity[]: that
    // array gets wholesale-replaced by upsert (its payload always includes
    // `activity`, defaulting to [] when the frontend's local event object
    // doesn't carry it, which listByWorkspaceYear's DTO never does) - so it
    // silently loses this signal the first time anyone edits the event.
    // Backfilled for pre-existing rows via websiteStats.js's one-time
    // backfillWebsiteOrigin action (source: the append-only activityLog
    // table, keyed by event, which upsert never touches).
    websiteOrigin: v.optional(v.boolean()),
    // Offer code from a special landing page (e.g. YEAR_END_360_2026_LED_STANCHIONS), parsed from the message.
    websiteOffer: v.optional(v.string()),
    // Linked booking (multi-day / multi-region rows of one event): all rows share
    // bookingGroupId; the primary row holds the group's files and drawer updates.
    bookingGroupId: v.optional(v.string()),
    bookingGroupPrimary: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_event_key", ["eventKey"])
    .index("by_workspace_year", ["workspaceYear"])
    .index("by_date", ["date"])
    .index("by_booking_group", ["bookingGroupId"])
    .index("by_status", ["status"]),
  deletedEventKeys: defineTable({
    eventKey: v.string(),
    deletedAt: v.number(),
  }).index("by_event_key", ["eventKey"]),
  // Precomputed cross-client history for the Clients report (clientRecency),
  // covering every workspace year EXCEPT the currently-active one. The active
  // year is scanned live (small, indexed, and constantly changing), while
  // everything older is frozen and safe to cache - see clientRecencyCacheMeta
  // for which year is currently excluded.
  clientRecencyCache: defineTable({
    key: v.string(),
    name: v.string(),
    lastDate: v.string(),
    branches: v.array(v.string()),
    corporate: v.boolean(),
    priv: v.boolean(),
    totalBookings: v.number(),
  }).index("by_key", ["key"]),
  clientRecencyCacheMeta: defineTable({
    excludedYear: v.number(),
    updatedAt: v.number(),
  }),
  labelOptions: defineTable({
    columnKey: v.string(),
    optionKey: v.string(),
    name: v.string(),
    abbreviation: v.optional(v.string()),
    branchKey: v.optional(v.string()),
    displayName: v.optional(v.string()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    cellNumber: v.optional(v.string()),
    vehicleMake: v.optional(v.string()),
    vehicleColor: v.optional(v.string()),
    vehicleNumberPlate: v.optional(v.string()),
    email: v.optional(v.string()),
    address: v.optional(v.string()),
    addressPlaceId: v.optional(v.string()),
    addressLat: v.optional(v.union(v.number(), v.null())),
    addressLng: v.optional(v.union(v.number(), v.null())),
    isFullTimeEmployee: v.optional(v.boolean()),
    color: v.string(),
    order: v.number(),
    isActive: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_column", ["columnKey"])
    .index("by_column_option_key", ["columnKey", "optionKey"]),
  eventUpdates: defineTable({
    eventId: v.id("events"),
    body: v.string(),
    actorName: v.string(),
    legacyEntryId: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_event", ["eventId"]),
  eventFiles: defineTable({
    eventId: v.id("events"),
    name: v.string(),
    storageId: v.optional(v.id("_storage")),
    legacyFileId: v.optional(v.string()),
    contentType: v.optional(v.string()),
    sizeLabel: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_event", ["eventId"]),
  attendantFiles: defineTable({
    attendantId: v.id("labelOptions"),
    name: v.string(),
    fileCategory: v.string(),
    storageId: v.optional(v.id("_storage")),
    contentType: v.optional(v.string()),
    sizeLabel: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_attendant", ["attendantId"]),
  activityLog: defineTable({
    workspaceYear: v.number(),
    eventId: v.optional(v.id("events")),
    eventName: v.optional(v.string()),
    text: v.string(),
    shortText: v.string(),
    actorName: v.string(),
    legacyEntryId: v.optional(v.string()),
    actorUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    })
    .index("by_workspace_year", ["workspaceYear"])
    .index("by_event", ["eventId"]),
  eventBookings: defineTable({
      eventId: v.id("events"),
      eventKey: v.string(),
      token: v.string(),
    formData: bookingFormData,
    createdByUserId: v.optional(v.id("users")),
    submittedByUserId: v.optional(v.id("users")),
      publicAccessCount: v.number(),
      createdAt: v.number(),
      updatedAt: v.number(),
      submittedAt: v.optional(v.number()),
      lastSubmittedIp: v.optional(v.string()),
    })
      .index("by_event", ["eventId"])
      .index("by_event_key", ["eventKey"])
      .index("by_token", ["token"]),
  bookingSnapshots: defineTable({
      bookingId: v.id("eventBookings"),
      eventId: v.id("events"),
      storageId: v.id("_storage"),
      fileName: v.string(),
      sourceIp: v.optional(v.string()),
      submittedAt: v.number(),
      createdByUserId: v.optional(v.id("users")),
      createdByLabel: v.optional(v.string()),
      createdAt: v.number(),
    })
      .index("by_booking", ["bookingId"])
      .index("by_event", ["eventId"]),
  bookingChangeLog: defineTable({
      bookingId: v.id("eventBookings"),
      eventId: v.id("events"),
      source: v.string(),
      actorName: v.optional(v.string()),
      actorUserId: v.optional(v.id("users")),
      sourceIp: v.optional(v.string()),
      changes: v.array(v.object({
        field: v.string(),
        label: v.string(),
        from: v.string(),
        to: v.string(),
      })),
      createdAt: v.number(),
    })
      .index("by_booking", ["bookingId"])
      .index("by_event", ["eventId"]),
  commissionSnapshots: defineTable({
      month: v.string(),
      year: v.number(),
      period: v.string(),
      attendant: v.string(),
      storageId: v.id("_storage"),
      fileName: v.string(),
      createdAt: v.number(),
      createdByUserId: v.optional(v.id("users")),
    })
      .index("by_month_attendant", ["year", "month", "attendant"]),
  commissionSummarySnapshots: defineTable({
      month: v.string(),
      year: v.number(),
      period: v.string(),
      storageId: v.id("_storage"),
      fileName: v.string(),
      createdAt: v.number(),
      createdByUserId: v.optional(v.id("users")),
    })
      .index("by_month_period", ["year", "month", "period"]),
  commissionOverrides: defineTable({
      month: v.string(),
      year: v.number(),
      attendant: v.string(),
      eventId: v.string(),
      hoursPayable: v.optional(v.string()),
      amount: v.optional(v.string()),
      car: v.optional(v.string()),
      km: v.optional(v.string()),
      note: v.optional(v.string()),
      updatedAt: v.number(),
      updatedByUserId: v.optional(v.id("users")),
    })
      .index("by_month_attendant", ["year", "month", "attendant"])
      .index("by_month_attendant_event", ["year", "month", "attendant", "eventId"]),
  commissionRates: defineTable({
      singletonKey: v.string(),
      twoHours: v.number(),
      threeHours: v.number(),
      fourHours: v.number(),
      fiveHours: v.number(),
      sixPlusHours: v.number(),
      perKmRate: v.number(),
      updatedAt: v.number(),
      updatedByUserId: v.optional(v.id("users")),
    })
      .index("by_singleton_key", ["singletonKey"]),
  turnoverNoEventsOverrides: defineTable({
      regionKey: v.string(),
      year: v.number(),
      noEvents: v.number(),
      updatedAt: v.number(),
      updatedByUserId: v.optional(v.id("users")),
    })
      .index("by_region_year", ["regionKey", "year"]),
  columnPermissions: defineTable({
    columnKey: v.string(),
    subjectType: v.union(v.literal("role"), v.literal("user")),
    role: v.optional(v.union(v.literal("admin"), v.literal("manager"), v.literal("user"))),
    userId: v.optional(v.id("users")),
    canView: v.boolean(),
    canEdit: v.boolean(),
    updatedAt: v.number(),
  })
    .index("by_column", ["columnKey"])
    .index("by_column_role", ["columnKey", "role"])
    .index("by_column_user", ["columnKey", "userId"]),
  customColumns: defineTable({
    columnKey: v.string(),
    label: v.string(),
    type: v.union(
      v.literal("text"),
      v.literal("number"),
      v.literal("date"),
      v.literal("singleItem"),
      v.literal("multiItem"),
    ),
    order: v.number(),
    isActive: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_column_key", ["columnKey"])
    .index("by_order", ["order"]),
  staticColumnLabels: defineTable({
    columnKey: v.string(),
    label: v.string(),
    updatedAt: v.number(),
  }).index("by_column_key", ["columnKey"]),
  websiteStats: defineTable({
    date: v.string(),
    visits: v.number(),
    quotes: v.number(),
  }).index("by_date", ["date"]),
  // Precomputed day-bucketed Website Quote Conversion counts for every
  // workspace year EXCEPT the currently-active one (see the identical
  // pattern on clientRecencyCache/clientRecencyCacheMeta in events.js - a
  // plain events.collect() over 13k+ live rows times out as a reactive
  // query, so history is cached and only the active year is scanned live).
  quoteConversionCache: defineTable({
    date: v.string(),
    count: v.number(),
  }).index("by_date", ["date"]),
  quoteConversionCacheMeta: defineTable({
    excludedYear: v.number(),
    updatedAt: v.number(),
  }),
  // VPS/service health snapshots, pushed by the on-server collector cron.
  serverHealth: defineTable({
    ts: v.number(),
    diskPct: v.number(),
    memPct: v.number(),
    overallOk: v.boolean(),
    payload: v.string(), // full snapshot JSON (host + apps + containers)
  }).index("by_ts", ["ts"]),
  // Singleton row tracking whether we're currently in an alerted "issue"
  // state, so /health/ingest only emails on a state change (or once/day
  // while it stays unresolved) instead of every 5-minute snapshot.
  serverHealthAlertState: defineTable({
    state: v.string(), // "ok" | "issue"
    startedAt: v.number(), // when the current issue began (0 while "ok")
    lastSentAt: v.number(),
    lastReason: v.string(),
  }),
  // Automated backup runs (one row per run), pushed by the backup cron.
  serverBackups: defineTable({
    ts: v.number(),
    ok: v.boolean(),
    target: v.string(),
    sizeBytes: v.number(),
    label: v.string(),
    detail: v.string(),
    durationMs: v.number(),
  }).index("by_ts", ["ts"]),
  // Editable fixed-monthly expenses (Finances > Expenses): a single "current"
  // document plus named point-in-time snapshots (history over years).
  expensesCurrent: defineTable({
    data: v.any(),
    updatedAt: v.number(),
    updatedByEmail: v.optional(v.string()),
  }),
  directorsCurrent: defineTable({
    data: v.any(),
    updatedAt: v.number(),
    updatedByEmail: v.optional(v.string()),
  }),
  salariesCurrent: defineTable({
    data: v.any(),
    updatedAt: v.number(),
    updatedByEmail: v.optional(v.string()),
  }),
  commissionConfig: defineTable({
    start: v.number(),
    step: v.number(),
    amount: v.number(),
    updatedAt: v.number(),
  }),
  expenseSnapshots: defineTable({
    name: v.string(),
    data: v.any(),
    createdAt: v.number(),
    createdByEmail: v.optional(v.string()),
  }).index("by_created", ["createdAt"]),
  // Weekly (or manually triggered) AI analysis of GA4 + Search Console + Ads.
  // `report` = JSON string {summary, quickWins, sections[...]} from the model.
  aiReports: defineTable({
    createdAt: v.number(),
    trigger: v.string(), // "cron" | "manual"
    status: v.string(), // "running" | "done" | "error"
    model: v.optional(v.string()),
    periodLabel: v.optional(v.string()),
    report: v.optional(v.string()),
    error: v.optional(v.string()),
    finishedAt: v.optional(v.number()),
    emailedTo: v.optional(v.string()),
  }).index("by_created", ["createdAt"]),
  // Long-lived OAuth refresh tokens for external analytics integrations
  // (currently "ga4"). One row per integration key.
  googleReviewOAuthStates: defineTable({
    digest: v.string(),
    verifier: v.string(),
    userId: v.id("users"),
    expiresAt: v.number(),
  }).index("by_digest", ["digest"]).index("by_user", ["userId"]),
  integrations: defineTable({
    key: v.string(),
    refreshToken: v.string(),
    connectedByEmail: v.optional(v.string()),
    connectedAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
});
