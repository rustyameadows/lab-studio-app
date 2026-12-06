import Foundation

@main
struct WidgetFreshnessSmoke {
    static func main() throws {
        typealias Printer = StudioWidgetSnapshot.Printer
        let seen = "2026-12-05T15:10:00+00:00"
        let reportedAt = try Date.ISO8601FormatStyle().parse(seen)
        let readAt = reportedAt.addingTimeInterval(10)

        func printer(_ connection: String, state: String = "RUNNING", seenAt: String? = "2026-12-05T15:10:00+00:00",
                     id: String = "printer") -> Printer {
            Printer(id: id, name: "Test printer", connection: connection, state: state,
                    progress: 42, seenAt: seenAt, observedAt: readAt)
        }
        func snapshot(_ observedAt: Date, _ printers: [Printer], studioKey: String? = nil) -> StudioWidgetSnapshot {
            StudioWidgetSnapshot(observedAt: observedAt, filamentCount: 3, swatchedCount: 1, deviceCount: printers.count,
                                 featuredFilament: nil, printers: printers, isDemo: false, studioKey: studioKey)
        }

        let live = printer("live")
        precondition(live.phase == .printing && live.progress == 42 && live.reportedAt == reportedAt)
        precondition(live.freshReportDate(at: readAt) == reportedAt)
        precondition(live.staleDate == reportedAt.addingTimeInterval(Printer.freshness))
        precondition(live.displayPhase(at: reportedAt.addingTimeInterval(Printer.freshness)) == .stale)
        precondition(live.freshReportDate(at: reportedAt.addingTimeInterval(-6)) == nil)
        let demo = printer("demo", seenAt: "2026-12-05T15:10:00.125000+00:00")
        precondition(demo.reportedAt == reportedAt.addingTimeInterval(0.125))
        precondition(printer("demo", seenAt: nil).reportedAt == readAt)
        precondition(printer("demo", seenAt: "bad timestamp").freshReportDate(at: readAt) == nil)
        precondition(printer("live", seenAt: nil).displayPhase(at: readAt) == .stale)

        let stale = printer("stale")
        let offline = printer("offline")
        precondition(stale.phase == .stale && stale.progress == nil && stale.reportedAt == reportedAt)
        precondition(offline.phase == .offline && offline.progress == nil && offline.reportedAt == reportedAt)
        precondition(stale.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                          progress: 41, at: readAt) == nil)
        precondition(offline.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                            progress: 41, at: readAt) == nil)
        precondition(live.activityChange(after: reportedAt, phase: .printing, progress: 41, at: readAt) == nil)
        precondition(live.activityChange(after: reportedAt.addingTimeInterval(1), phase: .printing,
                                         progress: 41, at: readAt) == nil)
        precondition(live.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                         progress: 41, at: readAt) == .update(reportedAt))
        precondition(live.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                         progress: 42, at: readAt) == nil)
        precondition(live.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                         progress: 42, at: reportedAt.addingTimeInterval(63)) == .update(reportedAt))
        let done = printer("live", state: "FINISH")
        precondition(done.phase == .finished)
        precondition(done.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                         progress: 42, at: readAt) == .end(reportedAt))
        precondition(done.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                         progress: 42, at: reportedAt.addingTimeInterval(91)) == nil)
        let failed = printer("live", state: "FAILED")
        precondition(failed.phase == .failed)
        precondition(failed.activityChange(after: reportedAt.addingTimeInterval(-1), phase: .printing,
                                           progress: 42, at: readAt) == .end(reportedAt))
        precondition(failed.activityChange(after: reportedAt, phase: .printing,
                                           progress: 42, at: readAt) == nil)
        let staleFailure = printer("stale", state: "FAILED")
        precondition(staleFailure.phase == .stale && staleFailure.activityChange(
            after: reportedAt.addingTimeInterval(-1), phase: .printing, progress: 42, at: readAt
        ) == nil)

        let previous = snapshot(readAt, [live])
        precondition(!snapshot(reportedAt.addingTimeInterval(20), [live]).shouldPublishWidget(replacing: previous))
        precondition(snapshot(readAt, [stale]).shouldPublishWidget(replacing: previous))
        precondition(snapshot(readAt, [offline]).shouldPublishWidget(replacing: previous))
        let laterReport = printer("live", seenAt: "2026-12-05T15:10:35+00:00")
        precondition(!snapshot(reportedAt.addingTimeInterval(40), [laterReport]).shouldPublishWidget(replacing: previous))
        precondition(snapshot(reportedAt.addingTimeInterval(65), [laterReport]).shouldPublishWidget(replacing: previous))
        precondition(!snapshot(reportedAt.addingTimeInterval(65), [live]).shouldPublishWidget(replacing: previous))
        precondition(snapshot(readAt, [printer("offline", id: "old"), live]).featuredPrinter == live)
        precondition(snapshot(readAt, [printer("live", state: "IDLE", id: "idle"), failed]).featuredPrinter == failed)

        let origin = URL(string: "https://fixture.local:18777")!
        let legacyKey = StudioWidgetSnapshot.scope(studioID: nil, origin: origin)!
        precondition(legacyKey.hasPrefix("legacy-") && !legacyKey.contains(origin.host!))
        precondition(StudioWidgetSnapshot.scope(studioID: nil, origin: origin) == legacyKey)
        precondition(StudioWidgetSnapshot.scope(studioID: "new-studio", origin: origin) == "new-studio")
        let scoped = snapshot(readAt, [live], studioKey: "prior-studio")
        let changed = snapshot(reportedAt, [live], studioKey: "new-studio")
        precondition(changed.shouldPublishWidget(replacing: scoped))
        precondition(!changed.hasSameWidgetContent(as: scoped))

        let active = printer("live", id: "1")
        let idle = printer("live", state: "IDLE", id: "2")
        let all = snapshot(readAt, [active, idle], studioKey: "same-studio")
        let saved = try JSONDecoder().decode(StudioWidgetSnapshot.self, from: JSONEncoder().encode(all))
        let selected = saved.widgetSelection(for: idle)!
        precondition(saved.studioKey == "same-studio" && saved.printers == [active, idle])
        precondition(saved.printer(forWidgetSelection: nil) == active)
        precondition(saved.printer(forWidgetSelection: selected.id) == idle)
        precondition(StudioWidgetPrinterSelection(url: selected.url) == selected)
        precondition(StudioWidgetPrinterSelection(id: "same-studio/02") == nil)
        precondition(StudioWidgetPrinterSelection(id: "same%2Fstudio/2") == nil)
        precondition(StudioWidgetPrinterSelection(url: URL(string: selected.url.absoluteString + "?skip=1")!) == nil)
        precondition(snapshot(readAt, [active], studioKey: "same-studio").printer(forWidgetSelection: selected.id) == nil)
        precondition(snapshot(readAt, [active, idle], studioKey: "other-studio").printer(forWidgetSelection: selected.id) == nil)

        let refreshedIdle = printer("live", state: "IDLE", seenAt: "2026-12-05T15:10:35+00:00", id: "2")
        precondition(!snapshot(reportedAt.addingTimeInterval(40), [active, refreshedIdle], studioKey: saved.studioKey)
            .shouldPublishWidget(replacing: saved))
        precondition(snapshot(reportedAt.addingTimeInterval(65), [active, refreshedIdle], studioKey: saved.studioKey)
            .shouldPublishWidget(replacing: saved))
        let stoppedIdle = printer("offline", id: "2")
        precondition(snapshot(readAt, [active, stoppedIdle], studioKey: saved.studioKey).shouldPublishWidget(replacing: saved))

        let oldJSON = """
        {"observedAt":0,"filamentCount":3,"swatchedCount":1,"deviceCount":1,
         "printers":[{"id":"old","name":"Old printer","phase":"printing","progress":42}],"isDemo":false}
        """
        let legacy = try JSONDecoder().decode(StudioWidgetSnapshot.self, from: Data(oldJSON.utf8))
        precondition(legacy.studioKey == nil)
        precondition(legacy.featuredPrinter?.reportedAt == nil)
        precondition(legacy.featuredPrinter?.displayPhase(at: legacy.observedAt) == .stale)
        print("Widget freshness passed Live Activity ordering, per-printer freshness, scoped routes and legacy decoding.")
    }
}
