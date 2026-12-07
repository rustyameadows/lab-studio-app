import Foundation

enum StudioMode: String, CaseIterable {
    case local = "This Mac"
    case connected = "Connect to a studio"
    case demo = "Try the demo"
}

enum StudioConnectionStartup {
    static let modeKey = "lastLabStudioMode"
    static let confirmedLocalKey = "confirmedLocalStudioStartup"
    static let addressKey = "lastLabStudioAddress"
    static let sshKey = "lastLabStudioSSH"
    static let remoteMethodKey = "lastLabStudioRemoteMethod"

    static func resumeMode(hasRememberedRemote: Bool, in preferences: UserDefaults = .standard) -> StudioMode? {
        let mode = preferences.string(forKey: modeKey).flatMap(StudioMode.init(rawValue:))
        switch mode {
        case .connected where hasRememberedRemote:
            return .connected
        case .local where preferences.bool(forKey: confirmedLocalKey) || !hasRememberedRemote:
            return .local
        default:
            return nil
        }
    }

    static func rememberLocal(in preferences: UserDefaults = .standard) {
        preferences.set(true, forKey: confirmedLocalKey)
        preferences.set(StudioMode.local.rawValue, forKey: modeKey)
    }
}
