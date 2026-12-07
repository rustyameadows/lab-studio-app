import Foundation
import Testing
@testable import LabStudio

@MainActor @Test func legacyLocalLaunchOffersRememberedStudioUntilLocalUseIsConfirmed() throws {
    let suite = "StudioConnectionStartupTests." + UUID().uuidString
    let preferences = try #require(UserDefaults(suiteName: suite))
    defer { preferences.removePersistentDomain(forName: suite) }

    let address = "http://127.0.0.1:18765"
    let profile = StudioSSHProfile(target: "studio@192.168.1.50", sshPort: 22, servicePort: 8765,
                                   identityFile: "", knownHostsFile: "")
    let encoded = try JSONEncoder().encode(profile)
    preferences.set(StudioMode.local.rawValue, forKey: StudioConnectionStartup.modeKey)
    preferences.set(address, forKey: StudioConnectionStartup.addressKey)
    preferences.set(encoded, forKey: StudioConnectionStartup.sshKey)
    preferences.set("ssh", forKey: StudioConnectionStartup.remoteMethodKey)

    #expect(StudioConnectionStartup.resumeMode(hasRememberedRemote: true, in: preferences) == nil)
    #expect(StudioConnectionStartup.resumeMode(hasRememberedRemote: false, in: preferences) == .local)

    StudioConnectionStartup.rememberLocal(in: preferences)

    #expect(StudioConnectionStartup.resumeMode(hasRememberedRemote: true, in: preferences) == .local)
    #expect(preferences.string(forKey: StudioConnectionStartup.addressKey) == address)
    #expect(preferences.data(forKey: StudioConnectionStartup.sshKey) == encoded)
    #expect(preferences.string(forKey: StudioConnectionStartup.remoteMethodKey) == "ssh")

    preferences.set(StudioMode.connected.rawValue, forKey: StudioConnectionStartup.modeKey)
    #expect(StudioConnectionStartup.resumeMode(hasRememberedRemote: true, in: preferences) == .connected)
}
