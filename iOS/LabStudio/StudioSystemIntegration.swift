import AppIntents
import Foundation
import WidgetKit
#if os(iOS)
import ActivityKit
#endif

@MainActor
enum StudioSystemIntegration {
    static func publish(_ snapshot: StudioWidgetSnapshot) async {
        let previous = StudioWidgetStore.load()
        if let previous {
            if snapshot.observedAt >= previous.observedAt &&
                (!snapshot.hasSameWidgetContent(as: previous) || snapshot.observedAt >= previous.staleDate.addingTimeInterval(-60)) {
                writeWidget(snapshot)
            }
        } else {
            writeWidget(snapshot)
        }

        #if os(iOS)
        for activity in Activity<StudioPrintActivityAttributes>.activities {
            let previous = activity.content.state
            guard snapshot.observedAt > previous.reportedAt,
                  snapshot.isDemo == activity.attributes.isDemo,
                  let printer = snapshot.printers.first(where: { $0.id == activity.attributes.printerID }) else { continue }

            if printer.phase.hasActiveJob {
                if printer.phase != previous.phase || printer.progress != previous.progress ||
                    snapshot.observedAt.timeIntervalSince(previous.reportedAt) >= 60 {
                    await activity.update(activityContent(printer, observedAt: snapshot.observedAt))
                }
            } else if printer.phase == .idle {
                await activity.end(activityContent(printer, observedAt: snapshot.observedAt), dismissalPolicy: .immediate)
            }
            // Offline, missing or unknown reports leave the prior status dated as it ages.
        }
        #endif
    }

    static func clear() async {
        writeWidget(nil)
        #if os(iOS)
        for activity in Activity<StudioPrintActivityAttributes>.activities {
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

    static func isFollowing(printerID: String) -> Bool {
        #if os(iOS)
        Activity<StudioPrintActivityAttributes>.activities.contains { $0.attributes.printerID == printerID }
        #else
        false
        #endif
    }

    static func follow(_ printer: StudioWidgetSnapshot.Printer, in snapshot: StudioWidgetSnapshot) throws {
        #if os(iOS)
        guard canFollow else { throw StudioActivityError.disabled }
        guard printer.phase.hasActiveJob, snapshot.printers.contains(printer),
              Date.now.timeIntervalSince(snapshot.observedAt) < StudioPrintActivityAttributes.freshness else {
            throw StudioActivityError.outdated
        }
        guard !isFollowing(printerID: printer.id) else { return }
        let attributes = StudioPrintActivityAttributes(printerID: printer.id,
                                                       printerName: printer.name,
                                                       isDemo: snapshot.isDemo)
        _ = try Activity.request(attributes: attributes,
                                 content: activityContent(printer, observedAt: snapshot.observedAt), pushType: nil)
        #else
        throw StudioActivityError.disabled
        #endif
    }

    static func stopFollowing(printerID: String) async {
        #if os(iOS)
        for activity in Activity<StudioPrintActivityAttributes>.activities where activity.attributes.printerID == printerID {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        #endif
    }

    private static func writeWidget(_ snapshot: StudioWidgetSnapshot?) {
        if (try? StudioWidgetStore.store(snapshot)) == true {
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    #if os(iOS)
    private static func activityContent(_ printer: StudioWidgetSnapshot.Printer, observedAt: Date)
        -> ActivityContent<StudioPrintActivityAttributes.ContentState> {
        ActivityContent(state: .init(phase: printer.phase, progress: printer.progress, reportedAt: observedAt),
                        staleDate: observedAt.addingTimeInterval(StudioPrintActivityAttributes.freshness))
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
