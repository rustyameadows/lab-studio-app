import AppIntents
import Foundation
import WidgetKit
#if os(iOS)
import ActivityKit
#endif

@MainActor
enum StudioSystemIntegration {
    static let widgetSnapshotDidChange = Notification.Name("LabStudio.WidgetSnapshotDidChange")

    private static var pendingSnapshot: StudioWidgetSnapshot?
    private static var isPublishing = false

    static func publish(_ snapshot: StudioWidgetSnapshot) async {
        pendingSnapshot = snapshot
        guard !isPublishing else { return }
        isPublishing = true
        defer { isPublishing = false }
        while let next = pendingSnapshot {
            pendingSnapshot = nil
            await clearOtherStudios(retaining: next.studioKey)
            // A newer snapshot may arrive while ActivityKit finishes the previous scope.
            guard pendingSnapshot == nil else { continue }
            await publishCurrent(next)
        }
    }

    private static func publishCurrent(_ snapshot: StudioWidgetSnapshot) async {
        let previous = StudioWidgetStore.load()
        if previous.map({ snapshot.shouldPublishWidget(replacing: $0) }) ?? true {
            writeWidget(snapshot)
        }
        await updateActivities(printers: snapshot.printers, studioKey: snapshot.studioKey, isDemo: snapshot.isDemo)
    }

    static func publishBackgroundPrinterReports(_ reports: StudioScopedPrinterReports) async {
        guard !isPublishing, !Task.isCancelled else { return }
        let date = Date.now
        var printers: [StudioWidgetSnapshot.Printer] = []
        if let previous = StudioWidgetStore.load(), let refreshed = reports.applying(to: previous, at: date) {
            if refreshed.shouldPublishWidget(replacing: previous) { writeWidget(refreshed) }
            printers = refreshed.printers
        }
        #if os(iOS)
        let cachedIDs = Set(printers.map(\.id))
        for activity in Activity<StudioPrintActivityAttributes>.activities
        where activity.attributes.studioKey == reports.studioID && activity.attributes.isDemo == reports.demo {
            let attributes = activity.attributes
            if !cachedIDs.contains(attributes.printerID), let status = reports.reports[attributes.printerID] {
                printers.append(.init(id: attributes.printerID, name: attributes.printerName, status: status, observedAt: date))
            }
        }
        #endif
        await updateActivities(printers: printers, studioKey: reports.studioID, isDemo: reports.demo)
    }

    static func hasTrackedPrint(in studioID: String) -> Bool {
        #if os(iOS)
        Activity<StudioPrintActivityAttributes>.activities.contains {
            $0.attributes.studioKey == studioID && !$0.attributes.isDemo
        }
        #else
        false
        #endif
    }

    private static func updateActivities(printers: [StudioWidgetSnapshot.Printer], studioKey: String?, isDemo: Bool) async {
        #if os(iOS)
        for activity in Activity<StudioPrintActivityAttributes>.activities {
            guard !Task.isCancelled else { return }
            let previous = activity.content.state
            guard studioKey == activity.attributes.studioKey, isDemo == activity.attributes.isDemo,
                  let printer = printers.first(where: { $0.id == activity.attributes.printerID }) else { continue }

            switch printer.activityChange(after: previous.reportedAt, phase: previous.phase, progress: previous.progress, at: .now) {
            case .update(let reportedAt):
                await activity.update(activityContent(printer, reportedAt: reportedAt))
            case .end(let reportedAt):
                await activity.end(activityContent(printer, reportedAt: reportedAt), dismissalPolicy: .immediate)
            case nil:
                break
            }
        }
        #endif
    }

    private static func clearOtherStudios(retaining studioKey: String?) async {
        if let previous = StudioWidgetStore.load(), previous.studioKey != studioKey {
            writeWidget(nil)
        }
        #if os(iOS)
        for activity in Activity<StudioPrintActivityAttributes>.activities where activity.attributes.studioKey != studioKey {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        #endif
    }

    static var canFollow: Bool {
        #if os(iOS)
        ActivityAuthorizationInfo().areActivitiesEnabled
        #else
        false
        #endif
    }

    static func isFollowing(printerID: String, studioKey: String?) -> Bool {
        #if os(iOS)
        Activity<StudioPrintActivityAttributes>.activities.contains {
            $0.attributes.printerID == printerID && $0.attributes.studioKey == studioKey
        }
        #else
        false
        #endif
    }

    static func follow(_ printer: StudioWidgetSnapshot.Printer, in snapshot: StudioWidgetSnapshot) throws {
        #if os(iOS)
        guard canFollow else { throw StudioActivityError.disabled }
        guard printer.phase.hasActiveJob, snapshot.printers.contains(printer),
              let reportedAt = printer.freshReportDate(at: .now) else {
            throw StudioActivityError.outdated
        }
        guard !isFollowing(printerID: printer.id, studioKey: snapshot.studioKey) else { return }
        let attributes = StudioPrintActivityAttributes(printerID: printer.id,
                                                       printerName: printer.name,
                                                       isDemo: snapshot.isDemo,
                                                       studioKey: snapshot.studioKey)
        _ = try Activity.request(attributes: attributes,
                                 content: activityContent(printer, reportedAt: reportedAt), pushType: nil)
        #else
        throw StudioActivityError.disabled
        #endif
    }

    static func stopFollowing(printerID: String, studioKey: String?) async {
        #if os(iOS)
        for activity in Activity<StudioPrintActivityAttributes>.activities
        where activity.attributes.printerID == printerID && activity.attributes.studioKey == studioKey {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        #endif
    }

    private static func writeWidget(_ snapshot: StudioWidgetSnapshot?) {
        if (try? StudioWidgetStore.store(snapshot)) == true {
            WidgetCenter.shared.reloadAllTimelines()
            NotificationCenter.default.post(name: widgetSnapshotDidChange, object: nil)
        }
    }

    #if os(iOS)
    private static func activityContent(_ printer: StudioWidgetSnapshot.Printer, reportedAt: Date)
        -> ActivityContent<StudioPrintActivityAttributes.ContentState> {
        ActivityContent(state: .init(phase: printer.phase, progress: printer.progress, reportedAt: reportedAt),
                        staleDate: reportedAt.addingTimeInterval(StudioPrintActivityAttributes.freshness))
    }
    #endif
}

nonisolated private enum StudioActivityError: LocalizedError {
    case disabled, outdated

    var errorDescription: String? {
        switch self {
        case .disabled: "Live Activities are unavailable. Check Lab Studio in Settings."
        case .outdated: "Refresh printer status before following an active print."
        }
    }
}

nonisolated struct OpenFilamentLibraryIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Filament Library"
    static var openAppWhenRun: Bool { true }

    @MainActor func perform() async throws -> some IntentResult {
        StudioShortcutRoute.library.request()
        return .result()
    }
}

nonisolated struct OpenSwatchBenchIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Swatch Bench"
    static var openAppWhenRun: Bool { true }

    @MainActor func perform() async throws -> some IntentResult {
        StudioShortcutRoute.bench.request()
        return .result()
    }
}

nonisolated struct OpenDevicesIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Devices"
    static var openAppWhenRun: Bool { true }

    @MainActor func perform() async throws -> some IntentResult {
        StudioShortcutRoute.devices.request()
        return .result()
    }
}

nonisolated struct LabStudioAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: OpenFilamentLibraryIntent(), phrases: ["Open filament library in \(.applicationName)"],
                    shortTitle: "Filament Library", systemImageName: "circle.grid.2x2")
        AppShortcut(intent: OpenSwatchBenchIntent(), phrases: ["Open swatch bench in \(.applicationName)"],
                    shortTitle: "Swatch Bench", systemImageName: "square.stack.3d.up")
        AppShortcut(intent: OpenDevicesIntent(), phrases: ["Open devices in \(.applicationName)"],
                    shortTitle: "Devices", systemImageName: "printer")
    }
}
