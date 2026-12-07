import Foundation
import Security

enum StudioNearbyCredentials {
    private static let service = "io.github.rustyameadows.LabStudio.nearby-studio"

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: "preferred"]
    }

    static func load() throws -> StudioNearbyGrant? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw StudioAPIError.http(0, "Lab Studio could not read the saved pairing from Keychain.")
        }
        return try JSONDecoder().decode(StudioNearbyGrant.self, from: data)
    }

    static func save(_ grant: StudioNearbyGrant) throws {
        let data = try JSONEncoder().encode(grant)
        let values = [kSecValueData as String: data]
        let update = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if update == errSecSuccess { return }
        if update == errSecItemNotFound {
            var item = query
            item[kSecValueData as String] = data
            if SecItemAdd(item as CFDictionary, nil) == errSecSuccess { return }
        }
        throw StudioAPIError.http(0, "Lab Studio could not save the pairing in Keychain.")
    }
}
