import Foundation
import Security

enum When {
    private static let withFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let plain = ISO8601DateFormatter()

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        return withFraction.date(from: s) ?? plain.date(from: s)
    }

    /// The same moment in words, for VoiceOver: "4m" is read as "4 metres".
    static func spoken(_ s: String?, now: Date = Date()) -> String {
        guard let d = date(s) else { return "" }
        if now.timeIntervalSince(d) < 60 { return "just now" }
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return f.localizedString(for: d, relativeTo: now)
    }

    /// "now", "4m", "3h", "Tue", "Nov 2".
    static func short(_ s: String?, now: Date = Date()) -> String {
        guard let d = date(s) else { return "" }
        let secs = now.timeIntervalSince(d)
        if secs < 60 { return "now" }
        if secs < 3600 { return "\(Int(secs / 60))m" }
        if secs < 86400 { return "\(Int(secs / 3600))h" }
        let f = DateFormatter()
        f.dateFormat = secs < 6 * 86400 ? "EEE" : "MMM d"
        return f.string(from: d)
    }

    /// "in 3 hours", "Monday 9:00 AM".
    static func upcoming(_ s: String?, now: Date = Date()) -> String? {
        guard let d = date(s) else { return nil }
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return d.timeIntervalSince(now) < 86400 ? f.localizedString(for: d, relativeTo: now) : d.formatted(.dateTime.weekday(.wide).hour().minute())
    }

    static func elapsed(since s: String?, now: Date = Date()) -> String {
        guard let d = date(s) else { return "" }
        let secs = max(0, Int(now.timeIntervalSince(d)))
        return secs < 60 ? "\(secs)s" : "\(secs / 60)m \(secs % 60)s"
    }
}

enum Num {
    static func metric(_ value: Double?, unit: String) -> String {
        guard let value, value.isFinite else { return "–" }
        // Past what an Int holds (a bad value from anywhere): compact words, never a crash.
        guard abs(value) < 1e15 else { return value.formatted(.number.notation(.compactName)) }
        switch unit {
        case "usd":
            if abs(value) >= 10000 { return "$" + String(format: "%.1fk", value / 1000) }
            return value.rounded() == value ? "$\(Int(value).formatted())" : String(format: "$%.2f", value)
        case "percent":
            return String(format: value.rounded() == value ? "%.0f%%" : "%.1f%%", value)
        default:
            return value.rounded() == value ? Int(value).formatted() : String(format: "%.1f", value)
        }
    }

    /// The same figure for VoiceOver: whole dollars, never "$51.8k" (it reads the k as a letter).
    static func spokenMetric(_ value: Double?, unit: String) -> String {
        guard unit == "usd", let value, value.isFinite, abs(value) < 1e15 else { return metric(value, unit: unit) }
        return value.formatted(.currency(code: "USD").precision(.fractionLength(0)))
    }

    static func cents(_ cents: Int?) -> String {
        guard let cents else { return "–" }
        return "$" + (Double(cents) / 100).formatted(.number.precision(.fractionLength(cents % 100 == 0 ? 0 : 2)))
    }
}

/// The server secret (board key or gate password) lives in the Keychain, never in
/// UserDefaults or a file.
enum Keychain {
    private static let service = "com.wandr.tethr.ios"

    enum Lookup: Equatable {
        case found(String)
        case missing
        /// The keychain couldn't answer (locked, busy): nothing may be replaced on the strength of it.
        case failed
    }

    static func lookup(_ account: String) -> Lookup {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var item: CFTypeRef?
        switch SecItemCopyMatching(query as CFDictionary, &item) {
        case errSecSuccess:
            guard let data = item as? Data, let text = String(data: data, encoding: .utf8), !text.isEmpty else { return .missing }
            return .found(text)
        case errSecItemNotFound:
            return .missing
        default:
            return .failed
        }
    }

    static func read(_ account: String) -> String? {
        if case let .found(value) = lookup(account) { return value }
        return nil
    }

    /// This phone's key for the password gate at `origin` (scheme://host:port): 32 random bytes made on
    /// first use, kept only in this phone's keychain (never backed up, never synced, so a restored or
    /// copied phone has to be approved again). One key per server, so a mistyped or false address
    /// never gets the key the real gate approved. Nil if the keychain can't answer or hold it (the
    /// request then goes without it and the gate says why); an approved key is never replaced because
    /// the keychain was briefly unreadable.
    static func deviceKey(for origin: String) -> String? {
        let account = "gate-device-key|\(origin)"
        switch lookup(account) {
        case let .found(key): return key
        case .failed: return nil
        case .missing: break
        }
        // Before keys were per server there was one key; it belongs to the server the phone was
        // approved on, which is the first one to ask after the update.
        switch lookup(legacyDeviceKey) {
        case let .found(legacy):
            guard write(account, legacy) else { return nil }
            write(legacyDeviceKey, nil)
            return legacy
        case .failed: return nil
        case .missing: break
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        let key = Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return write(account, key) ? key : nil
    }

    static let legacyDeviceKey = "gate-device-key"

    /// Saves (or, with nil, removes) a secret. Readable only while the phone is unlocked, never backed
    /// up or synced. A new value replaces the old one in place, so a failed save never loses it.
    /// Returns whether it was saved.
    @discardableResult
    static func write(_ account: String, _ value: String?) -> Bool {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        guard let value, !value.isEmpty else {
            let status = SecItemDelete(base as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        let attributes: [String: Any] = [kSecValueData as String: Data(value.utf8), kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let updated = SecItemUpdate(base as CFDictionary, attributes as CFDictionary)
        if updated == errSecSuccess { return true }
        guard updated == errSecItemNotFound else { return false }
        return SecItemAdd(base.merging(attributes) { $1 } as CFDictionary, nil) == errSecSuccess
    }
}

/// A table read aloud a row at a time, each value with its column's name, so a row makes sense on
/// its own (VoiceOver otherwise reads cell after cell with no column).
enum TableWords {
    static func header(_ names: [String]) -> String { "Columns: " + names.joined(separator: ", ") }

    static func row(_ number: Int, _ values: [String], columns names: [String]) -> String {
        let pairs = values.enumerated().map { j, value in
            j < names.count && !names[j].isEmpty ? "\(names[j]): \(value.isEmpty ? "blank" : value)" : value
        }
        return "Row \(number). " + pairs.joined(separator: ", ")
    }
}
