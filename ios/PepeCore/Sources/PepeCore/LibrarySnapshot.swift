import Foundation

public struct MobilePaper: Codable, Identifiable, Hashable {
    public let id: String
    public let title: String
    public let author: String
    public let folder: String
    public let file: String
    public let citationCount: Int?
    public let citationSource: String?
    public let publishedAt: String?
    public let summary: String?
    public let rating: Int?
    public let review: String?
}

public struct LibrarySnapshot: Codable {
    public let version: Int
    public let exportedAt: String
    public let papers: [MobilePaper]

    public static func decode(_ data: Data) throws -> LibrarySnapshot {
        let snapshot = try JSONDecoder().decode(Self.self, from: data)
        guard snapshot.version == 1 else { throw SnapshotError.unsupportedVersion }
        var ids = Set<String>()
        for paper in snapshot.papers {
            guard !paper.id.isEmpty,
                  paper.id.range(of: "^[A-Za-z0-9-]+$", options: .regularExpression) != nil,
                  ids.insert(paper.id).inserted,
                  paper.file == "papers/\(paper.id).pdf",
                  (paper.citationCount ?? 0) >= 0 else { throw SnapshotError.invalidPaper }
        }
        return snapshot
    }
}

public enum SnapshotError: LocalizedError {
    case unsupportedVersion, invalidPaper
    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion: return "This library needs a newer version of Pepe."
        case .invalidPaper: return "The exported library contains an invalid or duplicate paper. Export it again from your Mac."
        }
    }
}
