import XCTest
@testable import PepeCore

final class LibrarySnapshotTests: XCTestCase {
    private func json(file: String = "papers/abc-123.pdf", version: Int = 1) -> Data {
        Data("""
        {"version":\(version),"exportedAt":"2026-10-18T00:00:00Z","papers":[{"id":"abc-123","title":"Attention","author":"A. Author","folder":"AI","file":"\(file)","citationCount":0,"summary":"- Evidence"}]}
        """.utf8)
    }
    func testDesktopSnapshotDecodesOptionalFieldsAndZeroCitations() throws {
        let snapshot = try LibrarySnapshot.decode(json())
        XCTAssertEqual(snapshot.papers.first?.citationCount, 0)
        XCTAssertEqual(snapshot.papers.first?.summary, "- Evidence")
        XCTAssertNil(snapshot.papers.first?.review)
    }
    func testRejectsEscapingAndAbsolutePaths() {
        for path in ["../secret.pdf", "/etc/passwd", "papers/other.pdf", "papers/../abc-123.pdf"] {
            XCTAssertThrowsError(try LibrarySnapshot.decode(json(file: path)))
        }
    }
    func testRejectsUnknownSchemaWithoutChangingLocalLibrary() {
        XCTAssertThrowsError(try LibrarySnapshot.decode(json(version: 2)))
    }
    func testRejectsDuplicateIDs() throws {
        var data = try JSONSerialization.jsonObject(with: json()) as! [String: Any]
        let paper = (data["papers"] as! [[String: Any]])[0]
        data["papers"] = [paper, paper]
        XCTAssertThrowsError(try LibrarySnapshot.decode(JSONSerialization.data(withJSONObject: data)))
    }
}
