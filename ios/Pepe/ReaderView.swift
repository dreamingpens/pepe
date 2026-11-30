import SwiftUI
import PDFKit
import PepeCore

struct ReaderView: View {
    let paper: MobilePaper
    @EnvironmentObject private var library: LibraryStore
    @State private var details = false
    @State private var currentPage = 0
    @State private var pageCount = 0
    @State private var jump = 0
    @State private var jumpRequest = 0
    @State private var search = ""
    @State private var findNext = 0

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Find in paper", text: $search).submitLabel(.search).onSubmit { findNext += 1 }
                Button("Find next") { findNext += 1 }.disabled(search.isEmpty)
            }.padding(.horizontal).padding(.vertical, 8)
            PDFReader(url: library.pdfURL(paper), initialPage: library.page(for: paper), jump: jump, jumpRequest: jumpRequest,
                      search: search, findNext: findNext) { page, total in
                currentPage = page
                pageCount = total
                library.savePage(page, for: paper)
            }
            HStack {
                Button { jump = max(0, currentPage - 1) + 1; jumpRequest += 1 } label: { Image(systemName: "chevron.left") }
                    .disabled(currentPage == 0)
                Spacer()
                Text(pageCount > 0 ? "Page \(currentPage + 1) of \(pageCount)" : "Opening…").font(.caption).monospacedDigit()
                Spacer()
                Button { jump = min(pageCount - 1, currentPage + 1) + 1; jumpRequest += 1 } label: { Image(systemName: "chevron.right") }
                    .disabled(currentPage >= pageCount - 1)
            }.padding()
        }
        .navigationTitle(paper.title).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Button("Details", systemImage: "doc.text.magnifyingglass") { details = true } }
            ToolbarItem(placement: .topBarTrailing) { ShareLink(item: library.pdfURL(paper)) { Image(systemName: "square.and.arrow.up") } }
        }
        .sheet(isPresented: $details) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        Text(paper.title).font(.system(.title, design: .serif))
                        Text(paper.author).foregroundStyle(.secondary)
                        if let count = paper.citationCount { Text("\(count.formatted()) citations · \(paper.citationSource ?? "Citation index")").font(.caption) }
                        if let rating = paper.rating, rating > 0 { Text(String(repeating: "★", count: min(5, rating))).foregroundStyle(.orange) }
                        if let review = paper.review, !review.isEmpty { Text("Your Mac review").font(.headline); Text(review) }
                        Text("Summary").font(.headline)
                        if let summary = paper.summary, !summary.isEmpty {
                            Text(.init(summary)).textSelection(.enabled)
                        } else { Text("Generate a summary on your Mac, then export and refresh the library.").foregroundStyle(.secondary) }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(24)
                }.navigationTitle("Paper").navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { details = false } } }
            }
        }
    }
}

private struct PDFReader: UIViewRepresentable {
    let url: URL
    let initialPage: Int
    let jump: Int
    let jumpRequest: Int
    let search: String
    let findNext: Int
    let changed: (Int, Int) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(changed: changed) }
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = .secondarySystemBackground
        view.document = PDFDocument(url: url)
        context.coordinator.view = view
        NotificationCenter.default.addObserver(context.coordinator, selector: #selector(Coordinator.pageChanged), name: .PDFViewPageChanged, object: view)
        DispatchQueue.main.async {
            view.layoutIfNeeded()
            if let document = view.document, let page = document.page(at: min(initialPage, max(0, document.pageCount - 1))) { view.go(to: page) }
            context.coordinator.pageChanged()
        }
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {
        let coordinator = context.coordinator
        if jumpRequest != coordinator.jumpRequest {
            coordinator.jumpRequest = jumpRequest
            if let page = view.document?.page(at: jump - 1) { view.go(to: page) }
        }
        if findNext != coordinator.findNext {
            coordinator.findNext = findNext
            guard !search.isEmpty, let document = view.document else { return }
            let selection = document.findString(search, fromSelection: view.currentSelection, withOptions: [.caseInsensitive]) ?? document.findString(search, fromSelection: nil, withOptions: [.caseInsensitive])
            if let selection { view.setCurrentSelection(selection, animate: true); view.go(to: selection) }
        }
    }
    static func dismantleUIView(_ view: PDFView, coordinator: Coordinator) {
        coordinator.pageChanged()
        NotificationCenter.default.removeObserver(coordinator)
    }
    final class Coordinator: NSObject {
        weak var view: PDFView?
        var jumpRequest = 0
        var findNext = 0
        let changed: (Int, Int) -> Void
        init(changed: @escaping (Int, Int) -> Void) { self.changed = changed }
        @objc func pageChanged() {
            guard let document = view?.document, let page = view?.currentPage else { return }
            let index = document.index(for: page)
            let count = document.pageCount
            DispatchQueue.main.async { self.changed(index, count) }
        }
    }
}
