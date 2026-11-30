// Runs with the Command Line Tools; XCTest additionally requires full Xcode.
import Foundation

@main
struct ValidateMobile {
    static func main() throws {
        func data(_ file: String = "papers/abc-123.pdf", version: Int = 1) -> Data {
            Data("""
            {"version":\(version),"exportedAt":"2026-10-18T00:00:00Z","papers":[{"id":"abc-123","title":"Paper","author":"Author","folder":"AI","file":"\(file)","citationCount":0,"summary":"- Finding"}]}
            """.utf8)
        }
        let snapshot = try LibrarySnapshot.decode(data())
        precondition(snapshot.papers[0].citationCount == 0)
        precondition(snapshot.papers[0].summary == "- Finding")
        precondition(snapshot.papers[0].review == nil)
        for invalid in [data("../secret"), data("/etc/passwd"), data("papers/other.pdf"), data(version: 2)] {
            do { _ = try LibrarySnapshot.decode(invalid); fatalError("Invalid export accepted") }
            catch is SnapshotError { }
        }
        var object = try JSONSerialization.jsonObject(with: data()) as! [String: Any]
        let paper = (object["papers"] as! [[String: Any]])[0]
        object["papers"] = [paper, paper]
        do { _ = try LibrarySnapshot.decode(JSONSerialization.data(withJSONObject: object)); fatalError("Duplicate IDs accepted") }
        catch is SnapshotError { }
        print("Mobile schema: optional fields, zero counts, traversal, version, duplicate-ID checks passed.")
    }
}
