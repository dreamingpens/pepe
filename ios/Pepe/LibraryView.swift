import SwiftUI
import UniformTypeIdentifiers
import PepeCore

struct LibraryView: View {
    @EnvironmentObject private var library: LibraryStore
    @State private var query = ""
    @State private var folder = "All papers"
    @State private var picker = false
    @State private var sortByCitations = false
    private var folders: [String] { ["All papers"] + Set(library.papers.map { $0.folder.isEmpty ? "Unfiled" : $0.folder }).sorted() }
    private var papers: [MobilePaper] {
        let matching = library.papers.filter {
            (folder == "All papers" || ($0.folder.isEmpty ? "Unfiled" : $0.folder) == folder) &&
            (query.isEmpty || "\($0.title) \($0.author)".localizedCaseInsensitiveContains(query))
        }
        return matching.sorted {
            if sortByCitations {
                if $0.citationCount != $1.citationCount { return ($0.citationCount ?? -1) > ($1.citationCount ?? -1) }
                if $0.publishedAt != $1.publishedAt { return ($0.publishedAt ?? "") > ($1.publishedAt ?? "") }
            }
            return $0.title.localizedStandardCompare($1.title) == .orderedAscending
        }
    }
    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("A little space to read.").font(.system(.largeTitle, design: .serif))
                        Text("Your papers, wherever you are.").foregroundStyle(.secondary)
                    }.padding(.vertical, 10)
                    Picker("Folder", selection: $folder) { ForEach(folders, id: \.self) { Text($0).tag($0) } }
                    Toggle("Sort by citations, then date", isOn: $sortByCitations)
                }
                if library.papers.isEmpty {
                    Section {
                        ContentUnavailableView("Bring your library", systemImage: "books.vertical", description: Text("On your Mac, choose Export for iPhone and select a folder in iCloud Drive. Then connect that folder here. PDFs and summaries stay available offline."))
                        Button("Connect library folder", systemImage: "folder.badge.plus") { picker = true }
                    }
                } else if papers.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else {
                    Section("\(papers.count) papers") {
                        ForEach(papers) { paper in
                            NavigationLink(value: paper) {
                                VStack(alignment: .leading, spacing: 7) {
                                    Text(paper.title).font(.system(.headline, design: .serif))
                                    if !paper.author.isEmpty { Text(paper.author).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                                    Text(paper.citationCount.map { "\($0.formatted()) citations" } ?? "Citations unavailable").font(.caption).foregroundStyle(.secondary)
                                    if let date = paper.publishedAt, !date.isEmpty { Text(date).font(.caption2).foregroundStyle(.secondary) }
                                }.padding(.vertical, 5)
                            }
                        }
                    }
                }
                Section {
                    Text("Refresh after exporting updates from your Mac. Reading positions are saved on this iPhone.").font(.footnote).foregroundStyle(.secondary)
                    if let date = library.lastImported { Text("Mac export: \(date)").font(.caption2).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle("pepe")
            .searchable(text: $query, prompt: "Title or author")
            .navigationDestination(for: MobilePaper.self) { ReaderView(paper: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Connect library folder", systemImage: "folder") { picker = true }
                        Button("Refresh from Mac", systemImage: "arrow.clockwise") { Task { await library.refresh() } }
                    } label: { Image(systemName: "ellipsis.circle") }.disabled(library.busy)
                }
            }
            .refreshable { await library.refresh() }
            .overlay {
                if library.busy {
                    ZStack {
                        Color.black.opacity(0.15).ignoresSafeArea()
                        VStack(spacing: 12) { ProgressView(); Text("Saving your offline library…") }
                            .padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
                    }
                }
            }
            .sheet(isPresented: $picker) { FolderPicker { url in Task { await library.connect(url) } } }
            .alert("Library", isPresented: Binding(get: { library.message != nil }, set: { if !$0 { library.message = nil } })) {
                Button("OK", role: .cancel) { library.message = nil }
            } message: { Text(library.message ?? "") }
        }
    }
}

private struct FolderPicker: UIViewControllerRepresentable {
    let selected: (URL) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(selected: selected) }
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
        picker.delegate = context.coordinator
        picker.allowsMultipleSelection = false
        return picker
    }
    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}
    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let selected: (URL) -> Void
        init(selected: @escaping (URL) -> Void) { self.selected = selected }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            if let url = urls.first { selected(url) }
        }
    }
}
