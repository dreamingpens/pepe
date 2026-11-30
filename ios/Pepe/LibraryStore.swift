import Foundation
import Combine
import PDFKit
import PepeCore

@MainActor
final class LibraryStore: ObservableObject {
    @Published var papers: [MobilePaper] = []
    @Published var busy = false
    @Published var message: String?
    @Published var lastImported: String?
    private let root: URL
    private let defaults: UserDefaults
    private var bookmark: Data? { get { defaults.data(forKey: "libraryBookmark") } set { defaults.set(newValue, forKey: "libraryBookmark") } }
    private var current: URL { root.appendingPathComponent("current", isDirectory: true) }

    init(root storageRoot: URL? = nil, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        root = storageRoot ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Pepe", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            let file = current.appendingPathComponent("pepe-library.json")
            if FileManager.default.fileExists(atPath: file.path) { apply(try LibrarySnapshot.decode(Data(contentsOf: file))) }
        } catch { message = error.localizedDescription }
    }

    private func apply(_ snapshot: LibrarySnapshot) {
        papers = snapshot.papers
        lastImported = snapshot.exportedAt
    }
    func pdfURL(_ paper: MobilePaper) -> URL { current.appendingPathComponent(paper.file) }
    func page(for paper: MobilePaper) -> Int { max(0, defaults.integer(forKey: "page.\(paper.id)")) }
    func savePage(_ page: Int, for paper: MobilePaper) { defaults.set(page, forKey: "page.\(paper.id)") }

    func connect(_ url: URL) async {
        guard !busy else { return }
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        do {
            let data = try url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)
            if await importFolder(url) { bookmark = data }
        } catch { message = error.localizedDescription }
    }
    func refresh() async {
        guard !busy else { return }
        guard let bookmark else { message = "Connect the folder exported from your Mac first."; return }
        do {
            var stale = false
            let url = try URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
            await connect(url)
        } catch { message = "Please reconnect your library folder. \(error.localizedDescription)" }
    }

    // Read under file coordination, then display local copies. The source is never edited.
    private func importFolder(_ url: URL) async -> Bool {
        busy = true
        defer { busy = false }
        let destination = root
        do {
            let snapshot = try await Task.detached(priority: .userInitiated) {
                let fm = FileManager.default
                let staging = destination.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try fm.createDirectory(at: staging.appendingPathComponent("papers"), withIntermediateDirectories: true)
                defer { try? fm.removeItem(at: staging) }
                var coordinationError: NSError?
                var result: Result<LibrarySnapshot, Error>?
                NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordinationError) { folder in
                    result = Result {
                        let bytes = try Data(contentsOf: folder.appendingPathComponent("pepe-library.json"))
                        let snapshot = try LibrarySnapshot.decode(bytes)
                        for paper in snapshot.papers {
                            let source = folder.appendingPathComponent(paper.file)
                            let resolved = source.resolvingSymlinksInPath().path
                            guard resolved.hasPrefix(folder.resolvingSymlinksInPath().path + "/") else { throw SnapshotError.invalidPaper }
                            let target = staging.appendingPathComponent(paper.file)
                            try fm.copyItem(at: source, to: target)
                            guard let pdf = PDFDocument(url: target), !pdf.isLocked, pdf.pageCount > 0 else {
                                throw CocoaError(.fileReadCorruptFile)
                            }
                        }
                        try bytes.write(to: staging.appendingPathComponent("pepe-library.json"), options: .atomic)
                        return snapshot
                    }
                }
                if let coordinationError { throw coordinationError }
                guard let result else { throw CocoaError(.fileReadUnknown) }
                let snapshot = try result.get()
                let current = destination.appendingPathComponent("current", isDirectory: true)
                if fm.fileExists(atPath: current.path) {
                    _ = try fm.replaceItemAt(current, withItemAt: staging)
                } else { try fm.moveItem(at: staging, to: current) }
                return snapshot
            }.value
            apply(snapshot)
            return true
        } catch {
            message = "Could not import the library. Ensure iCloud has finished downloading the exported folder, then retry. Your previous offline library is retained.\n\n\(error.localizedDescription)"
            return false
        }
    }
}
