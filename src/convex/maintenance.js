import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import { resolveStorageEvent } from "./bookingGroups";

// wipeRuntimeData (delete every event, update, log entry and stored file) was
// removed on 2026-09-21: nothing in the app called it, and one compromised
// admin login would have been enough to erase the live system. Restore from a
// backup into a scratch backend if a clean slate is ever needed.

// Internal (admin key / CLI only): four full-table scans, the same pattern that
// has crashed the backend before, must not be reachable anonymously.
export const runtimeCounts = internalQuery({
  args: {},
  handler: async (ctx) => {
    const events = await ctx.db.query("events").collect();
    const updates = await ctx.db.query("eventUpdates").collect();
    const activity = await ctx.db.query("activityLog").collect();
    const files = await ctx.db.query("eventFiles").collect();

    return {
      events: events.length,
      updates: updates.length,
      activity: activity.length,
      files: files.length,
    };
  },
});

// Internal (admin key / CLI only): bulk-correct the Excl JC column on rows
// tagged ONLY KwaZulu-Natal and/or North West (Johan's request, Nov 2026).
// Any row tagged with another region is refused, and a row is skipped unless
// it still holds the value the caller read (so a newer edit is never
// overwritten). Every change is written to the row's activity log.
const EXCL_JC_ALLOWED_BRANCHES = new Set(["KZN", "NW"]);

export const setRegionalExclJc = internalMutation({
  args: {
    changes: v.array(v.object({
      id: v.id("events"),
      expected: v.string(),
      value: v.string(),
      reason: v.string(),
    })),
    actorName: v.string(),
  },
  handler: async (ctx, args) => {
    const applied = [];
    const skipped = [];
    // Sequential on purpose: Promise.all over ctx.db has crashed this backend.
    for (const change of args.changes) {
      const event = await ctx.db.get(change.id);
      if (!event) { skipped.push({ id: change.id, why: "not found" }); continue; }
      const branches = event.branch || [];
      if (!branches.length || !branches.every((b) => EXCL_JC_ALLOWED_BRANCHES.has(b))) {
        skipped.push({ id: change.id, why: `branch ${branches.join(",")} not KZN/NW only` });
        continue;
      }
      const customFields = event.customFields || {};
      const current = String(customFields.custom_excl_jc || customFields.exclJc || "");
      if (current !== change.expected) {
        skipped.push({ id: change.id, why: `changed since read (now "${current}")` });
        continue;
      }
      await ctx.db.patch(event._id, {
        customFields: { ...customFields, custom_excl_jc: change.value },
        updatedAt: Date.now(),
      });
      const eventName = event.name || "Untitled event";
      const text = `Excl JC ${current || "(blank)"} -> ${change.value} (${change.reason}).`;
      await ctx.db.insert("activityLog", {
        workspaceYear: event.workspaceYear,
        eventId: event._id,
        eventName,
        text,
        shortText: `${eventName}: ${text}`.slice(0, 120),
        actorName: args.actorName,
        createdAt: Date.now(),
      });
      applied.push(change.id);
    }
    return { applied: applied.length, skipped };
  },
});

// Internal (admin key / CLI only): attach a PDF that was uploaded to storage
// (via adminGenerateUploadUrl) to a booking row, exactly like an upload in the
// Files tab: stored on the row's storage event (shared drawer for linked rows),
// skipped if a file with the same name is already there, logged in activity.
// The invoice number / ExVAT Auto are only filled when the row has none yet.
export const adminGenerateUploadUrl = internalMutation({
  args: {},
  handler: async (ctx) => ctx.storage.generateUploadUrl(),
});

export const adminAttachEventFile = internalMutation({
  args: {
    eventId: v.id("events"),
    storageId: v.id("_storage"),
    name: v.string(),
    sizeLabel: v.optional(v.string()),
    actorName: v.string(),
    invoiceNumber: v.optional(v.string()),
    exVatAuto: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const eventRecord = await ctx.db.get(args.eventId);
    if (!eventRecord) return { attached: false, why: "event not found" };
    const storageEvent = await resolveStorageEvent(ctx, eventRecord);
    const existingFiles = await ctx.db
      .query("eventFiles")
      .withIndex("by_event", (q) => q.eq("eventId", storageEvent._id))
      .collect();
    if (existingFiles.some((file) => file.name === args.name)) {
      await ctx.storage.delete(args.storageId);
      return { attached: false, why: "a file with this name is already on the row" };
    }
    const now = Date.now();
    await ctx.db.insert("eventFiles", {
      eventId: storageEvent._id,
      name: args.name,
      storageId: args.storageId,
      contentType: "application/pdf",
      sizeLabel: args.sizeLabel,
      createdAt: now,
    });
    const eventName = eventRecord.name || "Untitled event";
    const text = `Uploaded file: ${args.name}`;
    await ctx.db.insert("activityLog", {
      workspaceYear: eventRecord.workspaceYear,
      eventId: eventRecord._id,
      eventName,
      text,
      shortText: `${eventName}: ${text}`.slice(0, 120),
      actorName: args.actorName,
      createdAt: now,
    });
    const patch = {};
    if (args.invoiceNumber && !String(eventRecord.invoiceNumber || "").trim()) {
      patch.invoiceNumber = args.invoiceNumber;
      if (args.exVatAuto && !String(eventRecord.exVatAuto ?? "").trim()) patch.exVatAuto = args.exVatAuto;
    }
    if (Object.keys(patch).length) {
      await ctx.db.patch(eventRecord._id, { ...patch, updatedAt: now });
    }
    return { attached: true, filledInvoiceNumber: Boolean(patch.invoiceNumber) };
  },
});

// Internal (admin key / CLI only): correct the quote number, invoice number
// and/or ExVAT Auto on KZN/NW-only rows where the PDF reader picked up the
// wrong document (e.g. another booking's invoice uploaded to the row) or kept
// a quote amount after the invoice came in. Same guards as setRegionalExclJc:
// a field is only changed if it still holds the value the caller read, and
// every change is written to the row's activity log.
const DOCUMENT_FIELDS = ["quoteNumber", "invoiceNumber", "exVatAuto"];

export const setRegionalDocumentFields = internalMutation({
  args: {
    changes: v.array(v.object({
      id: v.id("events"),
      field: v.union(v.literal("quoteNumber"), v.literal("invoiceNumber"), v.literal("exVatAuto")),
      expected: v.string(),
      value: v.string(),
      reason: v.string(),
    })),
    actorName: v.string(),
  },
  handler: async (ctx, args) => {
    const applied = [];
    const skipped = [];
    // Sequential on purpose: Promise.all over ctx.db has crashed this backend.
    for (const change of args.changes) {
      if (!DOCUMENT_FIELDS.includes(change.field)) { skipped.push({ id: change.id, why: "field not allowed" }); continue; }
      const event = await ctx.db.get(change.id);
      if (!event) { skipped.push({ id: change.id, why: "not found" }); continue; }
      const branches = event.branch || [];
      if (!branches.length || !branches.every((b) => EXCL_JC_ALLOWED_BRANCHES.has(b))) {
        skipped.push({ id: change.id, why: `branch ${branches.join(",")} not KZN/NW only` });
        continue;
      }
      const current = String(event[change.field] ?? "");
      if (current !== change.expected) {
        skipped.push({ id: change.id, field: change.field, why: `changed since read (now "${current}")` });
        continue;
      }
      await ctx.db.patch(event._id, { [change.field]: change.value, updatedAt: Date.now() });
      const eventName = event.name || "Untitled event";
      const label = change.field === "exVatAuto" ? "ExVAT Auto" : change.field === "quoteNumber" ? "Quote #" : "Invoice #";
      const text = `${label} ${current || "(blank)"} -> ${change.value || "(blank)"} (${change.reason}).`;
      await ctx.db.insert("activityLog", {
        workspaceYear: event.workspaceYear,
        eventId: event._id,
        eventName,
        text,
        shortText: `${eventName}: ${text}`.slice(0, 120),
        actorName: args.actorName,
        createdAt: Date.now(),
      });
      applied.push({ id: change.id, field: change.field });
    }
    return { applied: applied.length, skipped };
  },
});
