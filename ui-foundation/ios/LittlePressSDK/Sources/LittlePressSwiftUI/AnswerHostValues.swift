import Foundation

/// Defensive Host-value validation helpers shared by SwiftUI answer renderers.
///
/// Renderer layer: enforces ASCII-only hostnames (domain labels, IPv4, or bracketed IPv6; Unicode
/// hostnames are normalized to ASCII punycode by the compiler) while allowing Unicode scalars in
/// path, query, and fragment. Matches `ascii_https_url` in Python, TypeScript `renderer-web`, and
/// Compose, verified against `ui-foundation/surface/contracts/fixtures/renderer/host-values.json`.

public let maxHttpsUrlLength = 2048
public let maxStableIdLength = 120

private let forbiddenHostScalars: Set<UInt32> = Set(
    " \t\r\n\u{000B}\u{000C}|\\/?#@%[]<>\"'`{}^!$&()*+,;=~:".unicodeScalars.map(\.value)
)

private func isControlScalar(_ value: UInt32) -> Bool {
    value <= 0x1F || (value >= 0x7F && value <= 0x9F)
}

private func isDisallowedDisplayControl(_ value: UInt32) -> Bool {
    isControlScalar(value) && value != 0x09 && value != 0x0A && value != 0x0D
}

private func isHostWhitespaceScalar(_ value: UInt32) -> Bool {
    switch value {
    case 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0x85, 0xA0, 0x1680,
         0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
        return true
    default:
        return false
    }
}

private func isFormatScalar(_ scalar: UnicodeScalar) -> Bool {
    scalar.properties.generalCategory == .format
}

private func isAsciiDigit(_ s: UnicodeScalar) -> Bool {
    s.value >= 0x30 && s.value <= 0x39
}

private func isAsciiAlphaNum(_ s: UnicodeScalar) -> Bool {
    (s.value >= 0x30 && s.value <= 0x39)
        || (s.value >= 0x41 && s.value <= 0x5A)
        || (s.value >= 0x61 && s.value <= 0x7A)
}

private func isHexDigit(_ s: UnicodeScalar) -> Bool {
    (s.value >= 0x30 && s.value <= 0x39)
        || (s.value >= 0x41 && s.value <= 0x46)
        || (s.value >= 0x61 && s.value <= 0x66)
}

private func isValidAsciiLabel(_ label: Substring) -> Bool {
    let count = label.unicodeScalars.count
    guard count >= 1 && count <= 63 else { return false }
    guard let first = label.unicodeScalars.first, let last = label.unicodeScalars.last else { return false }
    if first == "-" || last == "-" { return false }
    return label.unicodeScalars.allSatisfy { $0 == "-" || isAsciiAlphaNum($0) }
}

private func isValidIpv4Labels(_ labels: [Substring]) -> Bool {
    guard labels.count == 4 else { return false }
    for label in labels {
        let count = label.unicodeScalars.count
        guard count >= 1 && count <= 3 else { return false }
        if count > 1 && label.unicodeScalars.first == "0" { return false }
        guard label.unicodeScalars.allSatisfy(isAsciiDigit),
              let number = Int(label), number <= 255 else { return false }
    }
    return true
}

private func endsInNumberLabel(_ label: Substring) -> Bool {
    guard !label.isEmpty else { return false }
    if label.unicodeScalars.allSatisfy(isAsciiDigit) { return true }
    if label.hasPrefix("0x") || label.hasPrefix("0X") {
        let rest = label.dropFirst(2)
        return rest.unicodeScalars.allSatisfy(isHexDigit)
    }
    return false
}

private func isValidIpv6Host(_ host: Substring) -> Bool {
    guard !host.isEmpty && !host.contains("%") else { return false }
    let halves = host.components(separatedBy: "::")
    guard halves.count <= 2 else { return false }
    let hasCompression = halves.count == 2
    let left = halves[0].isEmpty ? [] : halves[0].split(separator: ":", omittingEmptySubsequences: false)
    let right = (hasCompression && !halves[1].isEmpty)
        ? halves[1].split(separator: ":", omittingEmptySubsequences: false)
        : []
    var groups = 0
    func checkGroups(_ items: [Substring], allowEmbeddedIpv4: Bool) -> Bool {
        for (index, part) in items.enumerated() {
            guard !part.isEmpty else { return false }
            if allowEmbeddedIpv4 && index == items.count - 1 && part.contains(".") {
                guard isValidIpv4Labels(part.split(separator: ".", omittingEmptySubsequences: false)) else {
                    return false
                }
                groups += 2
            } else {
                let count = part.unicodeScalars.count
                guard count >= 1 && count <= 4 && part.unicodeScalars.allSatisfy(isHexDigit) else {
                    return false
                }
                groups += 1
            }
        }
        return true
    }
    guard checkGroups(left, allowEmbeddedIpv4: !hasCompression) else { return false }
    if hasCompression && !checkGroups(right, allowEmbeddedIpv4: true) { return false }
    return hasCompression ? groups < 8 : groups == 8
}

private func isValidPort(_ port: Substring) -> Bool {
    let count = port.unicodeScalars.count
    guard count >= 1 && count <= 5 && port.unicodeScalars.allSatisfy(isAsciiDigit) else { return false }
    guard let number = Int(port), number <= 65535 else { return false }
    return true
}

private func isValidAsciiDomainOrIpv4(_ host: Substring) -> Bool {
    guard !host.isEmpty else { return false }
    for scalar in host.unicodeScalars {
        if scalar.value >= 0x80
            || forbiddenHostScalars.contains(scalar.value)
            || isControlScalar(scalar.value)
            || isHostWhitespaceScalar(scalar.value) {
            return false
        }
    }
    let trimmed = host.hasSuffix(".") ? host.dropLast() : host
    guard !trimmed.isEmpty && trimmed.unicodeScalars.count <= 253 else { return false }
    let labels = trimmed.split(separator: ".", omittingEmptySubsequences: false)
    guard labels.allSatisfy({ !$0.isEmpty }) else { return false }
    if let last = labels.last, endsInNumberLabel(last) {
        return isValidIpv4Labels(labels)
    }
    return labels.allSatisfy(isValidAsciiLabel)
}

private let executableLinkSchemes: Set<String> = ["javascript", "vbscript"]
private let rasterLinkDataSubtypes: Set<String> = ["png", "jpeg", "gif", "webp", "avif", "bmp"]
private let defaultOpenableLinkSchemes: Set<String> = ["http", "https", "mailto", "tel"]

private func hasControlOrWhitespace(_ value: String) -> Bool {
    for scalar in value.unicodeScalars {
        if isControlScalar(scalar.value) || isHostWhitespaceScalar(scalar.value) {
            return true
        }
    }
    return false
}

private func hasControl(_ value: String) -> Bool {
    for scalar in value.unicodeScalars {
        if isControlScalar(scalar.value) {
            return true
        }
    }
    return false
}

private func isValidSchemePrefix(_ scheme: Substring) -> Bool {
    guard let first = scheme.unicodeScalars.first else { return false }
    let isLetter = (first.value >= 0x41 && first.value <= 0x5A) || (first.value >= 0x61 && first.value <= 0x7A)
    guard isLetter else { return false }
    return scheme.unicodeScalars.allSatisfy { scalar in
        isAsciiAlphaNum(scalar) || scalar == "+" || scalar == "-" || scalar == "."
    }
}

private func validHttpOrHttpsUrl(_ value: String, maxLen: Int) -> String? {
    guard !value.isEmpty, value.unicodeScalars.count <= maxLen else { return nil }
    let lower = value.lowercased()
    let prefixLen: Int
    if lower.hasPrefix("https://") {
        prefixLen = 8
    } else if lower.hasPrefix("http://") {
        prefixLen = 7
    } else {
        return nil
    }
    let rest = value.dropFirst(prefixLen)
    guard !rest.hasPrefix("/") else { return nil }
    guard !hasControlOrWhitespace(value) else { return nil }
    let authorityEnd = rest.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? rest.endIndex
    let authority = rest[..<authorityEnd]
    guard !authority.isEmpty && !authority.contains("@") && !authority.contains("\\") else { return nil }
    if authority.hasPrefix("[") {
        guard let close = authority.firstIndex(of: "]") else { return nil }
        let ipv6Start = authority.index(after: authority.startIndex)
        let ipv6Host = authority[ipv6Start..<close]
        guard isValidIpv6Host(ipv6Host) else { return nil }
        let afterClose = authority.index(after: close)
        let tail = authority[afterClose...]
        if !tail.isEmpty {
            guard tail.hasPrefix(":") && isValidPort(tail.dropFirst()) else { return nil }
        }
        return value
    }
    guard !authority.contains("[") && !authority.contains("]") else { return nil }
    let host: Substring
    if let colon = authority.firstIndex(of: ":") {
        let portStart = authority.index(after: colon)
        let port = authority[portStart...]
        guard !port.contains(":") && isValidPort(port) else { return nil }
        host = authority[..<colon]
    } else {
        host = authority
    }
    guard isValidAsciiDomainOrIpv4(host) else { return nil }
    return value
}

private func dataImageSubtype(_ trimmed: String) -> String? {
    let lower = trimmed.lowercased()
    guard lower.hasPrefix("data:image/"), !hasControl(trimmed) else { return nil }
    guard let comma = trimmed.firstIndex(of: ",") else { return nil }
    let afterComma = trimmed.index(after: comma)
    guard afterComma < trimmed.endIndex else { return nil }
    let headerStart = lower.index(lower.startIndex, offsetBy: 11)
    let commaInLower = lower.firstIndex(of: ",") ?? lower.endIndex
    guard headerStart < commaInLower else { return nil }
    let header = lower[headerStart..<commaInLower]
    let subtype = header.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
    guard let first = subtype.unicodeScalars.first, isAsciiAlphaNum(first),
          subtype.unicodeScalars.allSatisfy({ isAsciiAlphaNum($0) || $0 == "." || $0 == "+" || $0 == "-" }) else {
        return nil
    }
    return String(subtype)
}

public func isExecutableUrl(_ value: String?) -> Bool {
    guard let value else { return false }
    let stripped = String(value.unicodeScalars.filter { $0.value > 0x20 }).lowercased()
    if stripped.hasPrefix("javascript:") || stripped.hasPrefix("vbscript:") { return true }
    if stripped.hasPrefix("data:") {
        return dataImageSubtype(value.trimmingCharacters(in: .whitespacesAndNewlines)) == nil
    }
    return false
}

public func validImageUrl(_ value: String?, maxLen: Int = maxHttpsUrlLength) -> String? {
    guard let raw = value else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let lower = trimmed.lowercased()
    if lower.hasPrefix("http://") || lower.hasPrefix("https://") {
        return validHttpOrHttpsUrl(trimmed, maxLen: maxLen)
    }
    if lower.hasPrefix("data:image/") {
        return dataImageSubtype(trimmed) != nil ? trimmed : nil
    }
    return nil
}

/// Validates any link URL that may be handed to the Host `actionHandler` or default opener.
/// Execution-layer safety: rejects `javascript:`, `vbscript:`, and non-raster `data:` (including
/// `data:text/html` and `data:image/svg+xml`) unconditionally. Safe raster `data:image/*` links
/// are allowed through to the Host `actionHandler` (never opened by the built-in default opener).
public func validLinkUrl(_ value: String?, maxLen: Int = maxHttpsUrlLength) -> String? {
    guard let raw = value else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !hasControlOrWhitespace(trimmed) else { return nil }
    guard let colon = trimmed.firstIndex(of: ":") else { return nil }
    let schemePart = trimmed[..<colon]
    guard isValidSchemePrefix(schemePart) else { return nil }
    let scheme = schemePart.lowercased()
    if executableLinkSchemes.contains(scheme) { return nil }
    if scheme == "data" {
        guard let subtype = dataImageSubtype(trimmed), rasterLinkDataSubtypes.contains(subtype) else { return nil }
        return trimmed
    }
    guard trimmed.unicodeScalars.count <= maxLen else { return nil }
    if scheme == "http" || scheme == "https" {
        return validHttpOrHttpsUrl(trimmed, maxLen: maxLen)
    }
    let afterColon = trimmed.index(after: colon)
    guard afterColon < trimmed.endIndex else { return nil }
    return trimmed
}

public func isDefaultOpenableLinkUrl(_ value: String?, maxLen: Int = maxHttpsUrlLength) -> Bool {
    guard let safe = validLinkUrl(value, maxLen: maxLen),
          let colon = safe.firstIndex(of: ":") else { return false }
    return defaultOpenableLinkSchemes.contains(safe[..<colon].lowercased())
}

public func validHttpsUrl(_ value: String?, maxLen: Int = maxHttpsUrlLength) -> String? {
    guard let value, !value.isEmpty, value.unicodeScalars.count <= maxLen else { return nil }
    guard value.hasPrefix("https://") && !value.hasPrefix("https:///") else { return nil }
    for scalar in value.unicodeScalars {
        if isControlScalar(scalar.value) || isHostWhitespaceScalar(scalar.value) {
            return nil
        }
    }
    let rest = value.dropFirst(8)
    let authorityEnd = rest.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? rest.endIndex
    let authority = rest[..<authorityEnd]
    guard !authority.isEmpty && !authority.contains("@") && !authority.contains("\\") else { return nil }
    if authority.hasPrefix("[") {
        guard let close = authority.firstIndex(of: "]") else { return nil }
        let ipv6Start = authority.index(after: authority.startIndex)
        let ipv6Host = authority[ipv6Start..<close]
        guard isValidIpv6Host(ipv6Host) else { return nil }
        let afterClose = authority.index(after: close)
        let tail = authority[afterClose...]
        if !tail.isEmpty {
            guard tail.hasPrefix(":") && isValidPort(tail.dropFirst()) else { return nil }
        }
        return value
    }
    guard !authority.contains("[") && !authority.contains("]") else { return nil }
    let host: Substring
    if let colon = authority.firstIndex(of: ":") {
        let portStart = authority.index(after: colon)
        let port = authority[portStart...]
        guard !port.contains(":") && isValidPort(port) else { return nil }
        host = authority[..<colon]
    } else {
        host = authority
    }
    guard isValidAsciiDomainOrIpv4(host) else { return nil }
    return value
}

public func validDisplayText(_ value: String?, maxLen: Int) -> String? {
    guard let value, !value.isEmpty, value.unicodeScalars.count <= maxLen else { return nil }
    var hasVisible = false
    for scalar in value.unicodeScalars {
        if isDisallowedDisplayControl(scalar.value) { return nil }
        if !isHostWhitespaceScalar(scalar.value) && !isFormatScalar(scalar) { hasVisible = true }
    }
    return hasVisible ? value : nil
}

public func validStableId(_ value: String?, maxLen: Int = maxStableIdLength) -> String? {
    guard let value, !value.isEmpty else { return nil }
    let scalars = value.unicodeScalars
    guard scalars.count <= maxLen else { return nil }
    guard let first = scalars.first, let last = scalars.last else { return nil }
    if isHostWhitespaceScalar(first.value) || isFormatScalar(first)
        || isHostWhitespaceScalar(last.value) || isFormatScalar(last) {
        return nil
    }
    for scalar in scalars {
        if isControlScalar(scalar.value) { return nil }
    }
    return value
}

public func nfcKey(_ value: String) -> String {
    value.precomposedStringWithCanonicalMapping
}

public func hasDuplicateNfcIds(_ ids: [String]) -> Bool {
    var seen = Set<String>()
    for item in ids {
        if !seen.insert(nfcKey(item)).inserted {
            return true
        }
    }
    return false
}
