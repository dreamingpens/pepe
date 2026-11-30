import Foundation

@main
struct ValidateMobileStore {
    @MainActor static func main() async throws {
        let fm = FileManager.default
        let base = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let source = base.appendingPathComponent("source")
        let local = base.appendingPathComponent("local")
        try fm.createDirectory(at: source.appendingPathComponent("papers"), withIntermediateDirectories: true)
        let suite = "pepe-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { try? fm.removeItem(at: base); defaults.removePersistentDomain(forName: suite) }
        let pdf = source.appendingPathComponent("papers/abc.pdf")
        try fm.copyItem(at: URL(fileURLWithPath: CommandLine.arguments[1]), to: pdf)
        func manifest(_ title: String) throws {
            let json = """
            {"version":1,"exportedAt":"2026-10-18","papers":[{"id":"abc","title":"\(title)","author":"Author","folder":"AI","file":"papers/abc.pdf"}]}
            """
            try Data(json.utf8).write(to: source.appendingPathComponent("pepe-library.json"))
        }
        try manifest("First")
        let store = LibraryStore(root: local, defaults: defaults)
        await store.connect(source)
        precondition(store.papers.first?.title == "First", store.message ?? "Import failed")
        store.savePage(4, for: store.papers[0])
        try manifest("Second")
        await store.refresh()
        precondition(store.papers.first?.title == "Second", store.message ?? "Replacement failed")
        let reopened = LibraryStore(root: local, defaults: defaults)
        precondition(reopened.papers.first?.title == "Second")
        precondition(reopened.page(for: reopened.papers[0]) == 4)
        try Data("corrupt".utf8).write(to: pdf)
        try manifest("Corrupt")
        await store.refresh()
        precondition(store.message != nil)
        precondition(store.papers.first?.title == "Second")
        let afterFailure = LibraryStore(root: local, defaults: defaults)
        precondition(afterFailure.papers.first?.title == "Second")
        print("Mobile storage: import, replacement, offline restart, page persistence, corrupt-PDF rollback passed.")
    }
}
