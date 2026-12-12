import AppKit
import Foundation
import Darwin

func snapshot(_ pasteboard: NSPasteboard) -> [[String: Data]]? {
    var items: [[String: Data]] = []
    for item in pasteboard.pasteboardItems ?? [] {
        var values: [String: Data] = [:]
        for type in item.types {
            guard let data = item.data(forType: type) else { return nil }
            values[type.rawValue] = data
        }
        items.append(values)
    }
    return items
}
func report(_ result: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}

func restoreSnapshot(_ original: [[String: Data]], to pasteboard: NSPasteboard) -> Bool {
    let items = original.map { values -> NSPasteboardItem in
        let item = NSPasteboardItem()
        for (type, data) in values {
            item.setData(data, forType: NSPasteboard.PasteboardType(type))
        }
        return item
    }
    pasteboard.clearContents()
    let wrote = items.isEmpty || pasteboard.writeObjects(items)
    let generation = pasteboard.changeCount
    return wrote && snapshot(pasteboard) == original && pasteboard.changeCount == generation
}

struct SyntheticClaim {
    let generation: Int
    let representations: [[String: Data]]
}

func claim(_ text: String, allowed: Set<String>, from pasteboard: NSPasteboard) -> SyntheticClaim? {
    guard allowed.contains(text) else { return nil }
    let generation = pasteboard.changeCount
    guard pasteboard.string(forType: .string) == text,
          let representations = snapshot(pasteboard),
          pasteboard.changeCount == generation else { return nil }
    return SyntheticClaim(generation: generation, representations: representations)
}

func claimIsCurrent(_ claim: SyntheticClaim, on pasteboard: NSPasteboard) -> Bool {
    let generation = pasteboard.changeCount
    guard generation == claim.generation,
          snapshot(pasteboard) == claim.representations else { return false }
    return pasteboard.changeCount == generation
}

func runSyntheticSelfTest() -> Int32 {
    let isolated = NSPasteboard.withUniqueName()
    defer { isolated.releaseGlobally() }
    let rawType = NSPasteboard.PasteboardType("dev.dnaforge.synthetic-clipboard")
    let opaque = Data([0, 255, 13, 10, 128])
    isolated.declareTypes([.string, rawType], owner: nil)
    let seeded = isolated.setString("SYNTHETIC_ORIGINAL", forType: .string) &&
        isolated.setData(opaque, forType: rawType)
    guard seeded, let original = snapshot(isolated),
          original.count == 1,
          original[0][rawType.rawValue] == opaque else {
        report(["selfTest": false, "reason": "synthetic-seed"])
        return 1
    }
    isolated.clearContents()
    isolated.setString("SYNTHETIC_OWNED", forType: .string)
    guard let owned = claim("SYNTHETIC_OWNED", allowed: ["SYNTHETIC_OWNED"], from: isolated),
          claimIsCurrent(owned, on: isolated),
          restoreSnapshot(original, to: isolated) else {
        report(["selfTest": false, "reason": "atomic-round-trip"])
        return 1
    }
    isolated.clearContents()
    isolated.setString("SYNTHETIC_OWNED", forType: .string)
    guard let previous = claim("SYNTHETIC_OWNED", allowed: ["SYNTHETIC_OWNED"], from: isolated) else {
        report(["selfTest": false, "reason": "synthetic-claim"])
        return 1
    }
    isolated.clearContents()
    isolated.setString("SYNTHETIC_OWNED", forType: .string)
    let foreignGeneration = isolated.changeCount
    guard let foreignSnapshot = snapshot(isolated) else {
        report(["selfTest": false, "reason": "foreign-snapshot-unavailable"])
        return 1
    }
    let preserved = !claimIsCurrent(previous, on: isolated) &&
        isolated.changeCount == foreignGeneration && snapshot(isolated) == foreignSnapshot
    guard preserved else {
        report(["selfTest": false, "reason": "foreign-generation"])
        return 1
    }
    isolated.clearContents()
    isolated.setString("SYNTHETIC_EOF_OWNED", forType: .string)
    guard let eofClaim = claim("SYNTHETIC_EOF_OWNED", allowed: ["SYNTHETIC_EOF_OWNED"], from: isolated),
          readLine() == nil, claimIsCurrent(eofClaim, on: isolated),
          restoreSnapshot(original, to: isolated) else {
        report(["selfTest": false, "reason": "synthetic-eof-restore"])
        return 1
    }
    report(["selfTest": true, "multiFormatRoundTrip": true,
            "sameTextNewGenerationPreserved": true, "eofRestore": true,
            "generalPasteboardAccessed": false])
    return 0
}

if CommandLine.arguments.dropFirst().elementsEqual(["--self-test"]) {
    exit(runSyntheticSelfTest())
}

var allowed: Set<String>? = nil
var pasteboardName: String? = nil
var expectedPasteboardName: String? = nil
let arguments = Array(CommandLine.arguments.dropFirst())
for argument in arguments {
    if argument.hasPrefix("--owned-texts=") {
        guard allowed == nil,
          let bytes = String(argument.dropFirst("--owned-texts=".count)).data(using: .utf8),
          let values = try? JSONSerialization.jsonObject(with: bytes) as? [String],
          !values.isEmpty else {
        report(["ready": false, "reason": "invalid-ownership"])
        exit(1)
    }
    allowed = Set(values)
    } else if argument.hasPrefix("--pasteboard-name=") {
        let name = String(argument.dropFirst("--pasteboard-name=".count))
        let prefix = "dnaforge-e2e-clipboard-"
        guard pasteboardName == nil, name.hasPrefix(prefix),
              UUID(uuidString: String(name.dropFirst(prefix.count))) != nil else {
            report(["ready": false, "reason": "invalid-pasteboard"])
            exit(1)
        }
        pasteboardName = name
    } else if argument.hasPrefix("--expected-pasteboard=") {
        guard expectedPasteboardName == nil else {
            report(["ready": false, "reason": "duplicate-expected-pasteboard"])
            exit(1)
        }
        expectedPasteboardName = String(argument.dropFirst("--expected-pasteboard=".count))
    } else {
        report(["ready": false, "reason": "invalid-arguments"])
        exit(1)
    }
}
let requestedName = pasteboardName ?? NSPasteboard.Name.general.rawValue
guard expectedPasteboardName == nil || expectedPasteboardName == requestedName else {
    report(["ready": false, "reason": "pasteboard-mismatch"])
    exit(1)
}
let pasteboard = pasteboardName.map { NSPasteboard(name: NSPasteboard.Name($0)) } ?? NSPasteboard.general
guard pasteboard.name.rawValue == requestedName else {
    report(["ready": false, "reason": "pasteboard-identity-mismatch"])
    exit(1)
}
let generation = pasteboard.changeCount
guard let original = snapshot(pasteboard), pasteboard.changeCount == generation else {
    report(["ready": false])
    exit(1)
}
report(["ready": true, "pid": ProcessInfo.processInfo.processIdentifier,
        "processGroupId": getpgrp(), "pasteboardName": pasteboard.name.rawValue,
        "generalPasteboardAccessed": pasteboardName == nil])
var ownedClaim: SyntheticClaim? = nil

while let line = readLine() {
    if line == "restore" { break }
    guard let bytes = line.data(using: .utf8),
          let command = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
          let operation = command["operation"] as? String else {
        report(["claimed": false, "reason": "invalid-command"])
        continue
    }
    if operation == "restore" { break }
    if operation == "claim", let allowed = allowed, let text = command["text"] as? String {
        if let next = claim(text, allowed: allowed, from: pasteboard) {
            ownedClaim = next
            report(["claimed": true])
        } else {
            report(["claimed": false, "reason": "ownership-mismatch"])
        }
    } else {
        report(["claimed": false, "reason": "unsupported-command"])
    }
}

if allowed != nil {
    if pasteboard.changeCount == generation && snapshot(pasteboard) == original &&
        pasteboard.changeCount == generation {
        report(["restored": true, "preservedNewCopy": false, "reason": "unchanged"])
        exit(0)
    }
    guard let owned = ownedClaim else {
        report(["restored": false, "preservedNewCopy": true, "reason": "unclaimed-mutation"])
        exit(1)
    }
    guard claimIsCurrent(owned, on: pasteboard) else {
        let newer = pasteboard.changeCount > owned.generation
        report(["restored": false, "preservedNewCopy": true,
                "reason": newer ? "newer-copy" : "ownership-unknown"])
        exit(newer ? 0 : 1)
    }
} else {
    let current = pasteboard.string(forType: .string) ?? ""
    let owned = current.contains("CONTROL_OUTPUT") ||
        current == "printf 'CONTEXT_%s\\n' 'PASTE'" ||
        current == "PRIVATE_MULTILINE\nSECOND_LINE\n"
    guard owned else {
        report(["restored": false, "preservedNewCopy": true])
        exit(0)
    }
}
let equal = restoreSnapshot(original, to: pasteboard)
report(["restored": equal, "preservedNewCopy": false, "reason": "exact-round-trip"])
exit(equal ? 0 : 1)
