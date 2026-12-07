import AppKit
import Combine
import Sparkle

@MainActor
final class StudioUpdates: ObservableObject {
    @Published private(set) var canUseCheckCommand = true
    @Published private(set) var automaticallyChecksForUpdates = false

    private let updaterController: SPUStandardUpdaterController?
    private let startupError: Error?

    var isAvailable: Bool { updaterController != nil }

    init() {
        guard Self.isConfigured(Bundle.main) else {
            updaterController = nil
            startupError = nil
            return
        }

        let controller = SPUStandardUpdaterController(
            startingUpdater: false,
            updaterDelegate: nil,
            userDriverDelegate: nil
        )
        let updater = controller.updater
        do {
            try updater.start()
            updaterController = controller
            startupError = nil
        } catch {
            updaterController = nil
            startupError = error
            return
        }

        updater.publisher(for: \.canCheckForUpdates)
            .assign(to: &$canUseCheckCommand)
        updater.publisher(for: \.automaticallyChecksForUpdates)
            .assign(to: &$automaticallyChecksForUpdates)
    }

    func checkForUpdates() {
        if let updater = updaterController?.updater {
            if updater.canCheckForUpdates {
                updater.checkForUpdates()
            }
            return
        }

        let alert = NSAlert()
        alert.messageText = "In-app updates unavailable"
        alert.informativeText = startupError?.localizedDescription
            ?? "This build uses manual updates. In-app updates are available in configured release builds."
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }

    func setAutomaticChecks(_ enabled: Bool) {
        updaterController?.updater.automaticallyChecksForUpdates = enabled
    }

    private static func isConfigured(_ bundle: Bundle) -> Bool {
        guard let feed = bundle.object(forInfoDictionaryKey: "SUFeedURL") as? String,
              let url = URL(string: feed),
              url.scheme?.lowercased() == "https",
              let host = url.host(), !host.isEmpty,
              url.user() == nil, url.password() == nil,
              let key = bundle.object(forInfoDictionaryKey: "SUPublicEDKey") as? String,
              Data(base64Encoded: key)?.count == 32 else { return false }
        return true
    }
}
