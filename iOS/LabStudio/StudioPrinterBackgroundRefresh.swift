#if os(iOS)
import BackgroundTasks
import Foundation
import WidgetKit

@MainActor
enum StudioPrinterBackgroundRefresh {
    static let taskIdentifier = "io.github.rustyameadows.LabStudio.iphone.printer-status"
    private static let targetKey = "LabStudio.BackgroundPrinterStatusTarget"
    private static var preparedConnection: UUID?

    static func rememberStudio(_ snapshot: StudioWidgetSnapshot, origin: URL?, connectionID: UUID) {
        guard origin?.scheme == "https", !snapshot.isDemo,
              let target = StudioPrinterRefreshTarget(origin: origin, studioID: snapshot.studioKey) else {
            UserDefaults.standard.removeObject(forKey: targetKey)
            preparedConnection = nil
            return
        }
        if configuredTarget != target, let data = try? JSONEncoder().encode(target) {
            UserDefaults.standard.set(data, forKey: targetKey)
        }
        guard preparedConnection != connectionID else { return }
        do {
            if let pairing = try StudioPairingStore.keychain.read(target.origin) {
                let readOnly = StudioPrinterRefreshTarget.readOnlyPairing(from: pairing)
                try StudioPairingStore.printerStatusKeychain.write(target.origin, readOnly)
            }
            preparedConnection = connectionID
        } catch {
            // The regular foreground pairing stays separate from the status-only credential.
        }
    }

    static func schedule() {
        guard let target = configuredTarget, !Task.isCancelled,
              StudioSystemIntegration.hasTrackedPrint(in: target.studioID) || hasSavedPrinters(in: target.studioID) else { return }
        let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
        request.earliestBeginDate = .now.addingTimeInterval(15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    static func refresh() async {
        guard let target = configuredTarget, await needsReports(for: target), !Task.isCancelled else { return }
        do {
            let credential = try StudioPairingStore.printerStatusKeychain.read(target.origin)
            let endpoint = try StudioEndpoint(target.origin.absoluteString).withSavedPairing(credential)
            let reports = try await target.read(using: endpoint.makeAPI())
            guard target == configuredTarget, !reports.demo, !Task.isCancelled else { return }
            await StudioSystemIntegration.publishBackgroundPrinterReports(reports)
        } catch let failure as StudioAPIError where failure.status == 401 || failure.status == 404 {
            // A gateway or Studio that predates scoped status lets the foreground app update as usual.
            return
        } catch StudioAPIError.studioChanged {
            return
        } catch {
            // A sleeping Studio or a phone away from its LAN gets another system refresh opportunity.
        }
        schedule()
    }

    private static var configuredTarget: StudioPrinterRefreshTarget? {
        guard let data = UserDefaults.standard.data(forKey: targetKey),
              let target = try? JSONDecoder().decode(StudioPrinterRefreshTarget.self, from: data),
              target.origin.absoluteString == UserDefaults.standard.string(forKey: "studioAddress") else { return nil }
        return target
    }

    private static func needsReports(for target: StudioPrinterRefreshTarget) async -> Bool {
        if StudioSystemIntegration.hasTrackedPrint(in: target.studioID) { return true }
        guard hasSavedPrinters(in: target.studioID) else { return false }
        return await withCheckedContinuation { continuation in
            WidgetCenter.shared.getCurrentConfigurations { result in
                let hasPrinter = (try? result.get().contains { $0.kind == "LabStudio.Printer" }) ?? false
                continuation.resume(returning: hasPrinter)
            }
        }
    }

    private static func hasSavedPrinters(in studioID: String) -> Bool {
        guard let snapshot = StudioWidgetStore.load(), snapshot.studioKey == studioID else { return false }
        return !snapshot.printers.isEmpty
    }
}
#endif
