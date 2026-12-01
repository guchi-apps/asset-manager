import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    canOverwriteRecordDay,
    decideZaimAutoSave,
    describeZaimSkipReason,
} from "./zaim-sync-policy"

const base = {
    hasValueToday: false,
    baselineValue: 100000,
    amount: 110000,
    overwriteExisting: false,
    detectLargeDiff: true,
}

describe("decideZaimAutoSave", () => {
    it("saves when there is no value for the day and the change is small", () => {
        assert.deepEqual(decideZaimAutoSave(base), { action: "save" })
    })

    it("skips when a value already exists and overwriting is disabled", () => {
        assert.deepEqual(decideZaimAutoSave({ ...base, hasValueToday: true }), {
            action: "skip",
            reason: "existing",
        })
    })

    it("overwrites an existing value when overwriting is enabled", () => {
        assert.deepEqual(
            decideZaimAutoSave({ ...base, hasValueToday: true, overwriteExisting: true }),
            { action: "save" }
        )
    })

    it("skips a change larger than the threshold", () => {
        assert.deepEqual(decideZaimAutoSave({ ...base, amount: 160000 }), {
            action: "skip",
            reason: "largeDiff",
        })
        assert.deepEqual(decideZaimAutoSave({ ...base, amount: 40000 }), {
            action: "skip",
            reason: "largeDiff",
        })
    })

    it("saves a large change when detection is disabled", () => {
        assert.deepEqual(
            decideZaimAutoSave({ ...base, amount: 160000, detectLargeDiff: false }),
            { action: "save" }
        )
    })

    it("saves when there is no baseline to compare against", () => {
        assert.deepEqual(decideZaimAutoSave({ ...base, baselineValue: null, amount: 999999 }), {
            action: "save",
        })
    })

    it("checks the existing value first so an overwrite-blocked entry is not reported as a large diff", () => {
        assert.deepEqual(decideZaimAutoSave({ ...base, hasValueToday: true, amount: 999999 }), {
            action: "skip",
            reason: "existing",
        })
    })

    it("skips when the source account has not been updated for the record day", () => {
        assert.deepEqual(
            decideZaimAutoSave({ ...base, sourceIsStale: true, detectStaleSource: true }),
            { action: "skip", reason: "staleSource" }
        )
    })

    it("saves a stale source when the detection is off (screen and API keep the old behaviour)", () => {
        assert.deepEqual(decideZaimAutoSave({ ...base, sourceIsStale: true }), { action: "save" })
    })

    it("saves when the source is up to date for the record day", () => {
        assert.deepEqual(decideZaimAutoSave({ ...base, detectStaleSource: true }), {
            action: "save",
        })
    })

    it("checks the existing value before staleness so the deploy-time run stays quiet", () => {
        assert.deepEqual(
            decideZaimAutoSave({
                ...base,
                hasValueToday: true,
                sourceIsStale: true,
                detectStaleSource: true,
            }),
            { action: "skip", reason: "existing" }
        )
    })

    it("reports staleness before a large diff so the cause is not misread", () => {
        assert.deepEqual(
            decideZaimAutoSave({
                ...base,
                amount: 999999,
                sourceIsStale: true,
                detectStaleSource: true,
            }),
            { action: "skip", reason: "staleSource" }
        )
    })
})

describe("canOverwriteRecordDay", () => {
    // The nightly run: crawled tonight, running tonight.
    const nightly = {
        crawlDayKey: "2026-08-26",
        todayKey: "2026-08-26",
        overwriteExisting: false,
        overwriteTodayOnly: true,
    }

    it("overwrites the current day so a wrong value is fixed the same night", () => {
        assert.equal(canOverwriteRecordDay({ ...nightly, dayKey: "2026-08-26" }), true)
    })

    it("overwrites a back-filled day because Zaim holds the settled value for it", () => {
        assert.equal(canOverwriteRecordDay({ ...nightly, dayKey: "2026-08-25" }), true)
    })

    it("keeps a manual edit on the crawl day when the run is not from that day", () => {
        // The deploy-time run reads last night's crawl, so the crawl day is yesterday.
        const deployRun = { ...nightly, crawlDayKey: "2026-08-25", todayKey: "2026-08-26" }
        assert.equal(canOverwriteRecordDay({ ...deployRun, dayKey: "2026-08-25" }), false)
    })

    it("overwrites the crawl day when a late nightly run passes the fired day (#1232)", () => {
        // 23:50 fired on 08-26 but started after midnight; the caller passes the fired day.
        const lateRun = { ...nightly, todayKey: "2026-08-26" }
        assert.equal(canOverwriteRecordDay({ ...lateRun, dayKey: "2026-08-26" }), true)
        // Without it, the wall-clock day (08-27) misses the crawl day and keeps the old value.
        assert.equal(
            canOverwriteRecordDay({ ...nightly, todayKey: "2026-08-27", dayKey: "2026-08-26" }),
            false
        )
    })

    it("always overwrites when the caller can review the result", () => {
        assert.equal(
            canOverwriteRecordDay({
                ...nightly,
                dayKey: "2026-08-20",
                overwriteExisting: true,
                overwriteTodayOnly: false,
            }),
            true
        )
    })

    it("never overwrites when neither option is set", () => {
        assert.equal(
            canOverwriteRecordDay({ ...nightly, dayKey: "2026-08-26", overwriteTodayOnly: false }),
            false
        )
    })
})

describe("describeZaimSkipReason", () => {
    it("returns a message for every reason", () => {
        for (const reason of ["existing", "largeDiff", "staleSource", "writeFailed", "sourceMissing", "needsReview"] as const) {
            assert.ok(describeZaimSkipReason(reason).length > 0)
        }
    })
})
