import Foundation
import Security
import UIKit
import Capacitor

/// Hardware-backed iOS Keychain credential plugin using `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`
/// (never synced to iCloud/backups) and a `UserDefaults` first-launch sentinel to purge stale
/// Keychain items if the user previously uninstalled and reinstalled the app.
@objc(MiSecureStoragePlugin)
public class MiSecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MiSecureStoragePlugin"
    public let jsName = "MiSecureStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    private let serviceName = "dev.cmwang.mibandpulse.credentials"
    private let legacyServiceName = "cap_sec"
    private let installSentinelKey = "miband_pulse_keychain_initialized_v1"

    private func hasExistingSqliteDatabase() -> Bool {
        guard let libraryDir = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else {
            return false
        }
        let dbUrl = libraryDir
            .appendingPathComponent("CapacitorDatabase", isDirectory: true)
            .appendingPathComponent("miband_pulseSQLite.db")
        return FileManager.default.fileExists(atPath: dbUrl.path)
    }

    override public func load() {
        super.load()
        let defaults = UserDefaults.standard
        if !defaults.bool(forKey: installSentinelKey) {
            // Wipe any lingering items for our current Keychain service on first launch after install/reinstall.
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: serviceName
            ]
            let status = SecItemDelete(query as CFDictionary)
            var cleanupOk = (status == errSecSuccess || status == errSecItemNotFound)
            // On a true fresh install / reinstall (no prior SQLite DB), also purge legacy `cap_sec`
            // Keychain items; on an in-place upgrade from v0.1.7, keep `cap_sec` so JS can migrate them.
            if !hasExistingSqliteDatabase() {
                let legacyQuery: [String: Any] = [
                    kSecClass as String: kSecClassGenericPassword,
                    kSecAttrService as String: legacyServiceName
                ]
                let legacyStatus = SecItemDelete(legacyQuery as CFDictionary)
                cleanupOk = cleanupOk && (legacyStatus == errSecSuccess || legacyStatus == errSecItemNotFound)
            }
            if cleanupOk {
                defaults.set(true, forKey: installSentinelKey)
            }
        }
    }

    @objc public func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing required key parameter.", "INVALID_ARGUMENT")
            return
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            call.reject("Key not found.", "NOT_FOUND")
            return
        }
        guard status == errSecSuccess, let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else {
            call.reject("Keychain read failed (OSStatus \(status)).", "KEYCHAIN_ERROR")
            return
        }
        call.resolve(["value": value])
    }

    @objc public func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty,
              let value = call.getString("value"),
              let data = value.data(using: .utf8) else {
            call.reject("Missing required key or value parameter.", "INVALID_ARGUMENT")
            return
        }
        let baseQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: key
        ]
        var addQuery = baseQuery
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        var status = SecItemAdd(addQuery as CFDictionary, nil)
        if status == errSecDuplicateItem {
            let attrsToUpdate: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            ]
            status = SecItemUpdate(baseQuery as CFDictionary, attrsToUpdate as CFDictionary)
        }
        guard status == errSecSuccess else {
            call.reject("Keychain write failed (OSStatus \(status)).", "KEYCHAIN_ERROR")
            return
        }
        UserDefaults.standard.set(true, forKey: installSentinelKey)
        call.resolve(["value": true])
    }

    @objc public func remove(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing required key parameter.", "INVALID_ARGUMENT")
            return
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: key
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            call.reject("Keychain delete failed (OSStatus \(status)).", "KEYCHAIN_ERROR")
            return
        }
        call.resolve(["value": true])
    }
}

/// Custom Capacitor bridge controller that registers the local `MiHttpPlugin`
/// and `MiSecureStoragePlugin` for direct, CORS-free Xiaomi communication and
/// device-only Keychain credential storage.
class AppBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(MiHttpPlugin())
        bridge?.registerPluginInstance(MiSecureStoragePlugin())
    }
}
