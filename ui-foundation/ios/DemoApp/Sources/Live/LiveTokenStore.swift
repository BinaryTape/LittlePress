import Foundation
import Security

/// Per-origin studio token storage backed by the iOS Keychain.
/// Each service address keeps its own entry keyed by `tokenKey(origin)` (`scheme://host:port`)
/// so switching to another origin never sends a token entered for a different service.
enum LiveTokenStore {
    private static let service = "ai.littlepress.demo.aegis-live.token"

    /// Reads the token stored for `origin`, or `""` when none is saved.
    static func read(origin: String, service: String = Self.service) -> String {
        guard let account = tokenKey(origin) else { return "" }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data,
              let stored = String(data: data, encoding: .utf8),
              let token = LiveClient.usableToken(stored),
              !token.isEmpty else {
            return ""
        }
        return token
    }

    /// Saves `raw` for `origin` when it is a valid non-empty header token; ignores invalid values.
    @discardableResult
    static func write(origin: String, raw: String, service: String = Self.service) -> Bool {
        guard let account = tokenKey(origin),
              let token = LiveClient.usableToken(raw),
              !token.isEmpty,
              let data = token.data(using: .utf8) else {
            return false
        }
        let baseQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updateStatus = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return true
        }
        var addQuery = baseQuery
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(addQuery as CFDictionary, nil) == errSecSuccess
    }

    /// Removes any saved token for `origin` (used in tests and cleanup).
    static func delete(origin: String, service: String = Self.service) {
        guard let account = tokenKey(origin) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}
