import ImageIO
import PDFKit
import SwiftUI
import UIKit

/// Where a Drive tap goes. Paths are relative to the shared 00 Tethr folder.
enum DriveRoute: Hashable {
    case folder(path: String, name: String)
    case file(path: String)
}

extension EnvironmentValues {
    /// Where a Drive file opens from: set by the navigation stack that shows Drive, so a file grows
    /// out of the row you tapped and goes back into it.
    @Entry var driveZoom: Namespace.ID? = nil
}

struct DriveDestination: View {
    var route: DriveRoute
    @Environment(\.driveZoom) private var zoom

    var body: some View {
        switch route {
        case let .folder(path, name): DriveFolderView(path: path, name: name)
        case let .file(path):
            if let zoom {
                DriveFileView(path: path).opensFromSource(path, in: zoom)
            } else {
                DriveFileView(path: path)
            }
        }
    }
}

/// One folder of 00 Tethr, read only on the phone (moving and archiving stay on the Mac).
struct DriveFolderView: View {
    @Environment(AppModel.self) private var app
    var path: String
    var name: String
    @State private var entries: [DriveEntry] = []
    @State private var loaded = false
    @State private var error: String?
    @Environment(\.driveZoom) private var zoom

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let error { ErrorLine(message: error) { Task { await load() } } }
                if loaded && entries.isEmpty && error == nil {
                    EmptyNote(title: "This folder is empty").card()
                }
                if !loaded && error == nil {
                    // Rows that breathe until the real ones take their place.
                    Placeholder(bars: [0.7, 0.5, 0.8, 0.6, 0.4])
                        .padding(Page.cardPadding)
                        .card()
                        .transition(.swap)
                }
                if !entries.isEmpty {
                    LazyVStack(spacing: 0) {
                        ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                            NavigationLink(value: entry.isFolder ? DriveRoute.folder(path: entry.path, name: entry.name) : DriveRoute.file(path: entry.path)) {
                                row(entry)
                            }
                            .buttonStyle(.plain)
                            .overlay(alignment: .bottom) { if index < entries.count - 1 { Hairline(inset: 66) } }
                        }
                    }
                    .card()
                    .transition(.swap)
                }
            }
            .pageMargins()
            .motion(Motion.fade, value: loaded)
        }
        .tethrGround()
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    @ViewBuilder
    private func row(_ entry: DriveEntry) -> some View {
        let row = MoreRow(icon: entry.isFolder ? "folder" : icon(for: entry.name), title: entry.name, detail: entry.isFolder ? nil : detail(entry), spokenDetail: entry.isFolder ? nil : detail(entry, spoken: true))
        if let zoom, !entry.isFolder {
            row.motionSource(entry.path, in: zoom)
        } else {
            row
        }
    }

    private func detail(_ entry: DriveEntry, spoken: Bool = false) -> String {
        [entry.size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }, entry.modifiedAt.map { spoken ? "changed \(When.spoken($0))" : When.short($0) }]
            .compactMap { $0 }.joined(separator: spoken ? ", " : " · ")
    }

    private func icon(for name: String) -> String {
        switch (name as NSString).pathExtension.lowercased() {
        case "md", "txt": "doc.text"
        case "csv", "xlsx": "tablecells"
        case "pdf": "doc.richtext"
        case "png", "jpg", "jpeg", "gif", "webp": "photo"
        case "docx": "doc"
        case "pptx": "rectangle.on.rectangle"
        default: "doc"
        }
    }

    private func load() async {
        guard let backend = app.backend else { return }
        do {
            entries = try await backend.driveList(path: path).entries
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }
}

/// A file: Markdown rendered, CSV as a table, text as text, images and PDFs as they are.
struct DriveFileView: View {
    @Environment(AppModel.self) private var app
    var path: String
    @State private var file: DriveFile?
    @State private var image: UIImage?
    @State private var pdf: PDFDocument?
    @State private var error: String?

    private var name: String { (path as NSString).lastPathComponent }
    private var ext: String { (path as NSString).pathExtension.lowercased() }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let error { ErrorLine(message: error) }
                if let pdf {
                    PDFPreview(document: pdf)
                        .frame(height: 560)
                        .clipShape(RoundedRectangle(cornerRadius: Radius.inner, style: .continuous))
                } else if let image {
                    Image(uiImage: image).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: Radius.inner, style: .continuous))
                        .accessibilityLabel(name)
                } else if let file {
                    switch file.kind {
                    case "text", "office":
                        if ext == "csv", let content = file.content {
                            CSVTable(text: content)
                        } else if ["md", "markdown", "docx", "xlsx", "pptx"].contains(ext) || file.kind == "office" {
                            MarkdownView(text: stripFrontMatter(file.content ?? ""))
                        } else {
                            let content = file.content ?? ""
                            Text(verbatim: content.count > 60_000 ? String(content.prefix(60_000)) : content)
                                .font(Typo.mono).foregroundStyle(Ink.text).textSelection(.enabled)
                            if content.count > 60_000 {
                                Text("The rest is too long to show on the phone. Open it on your Mac.").font(Typo.caption).foregroundStyle(Ink.text3)
                            }
                        }
                    case "toolarge": EmptyNote(title: "Too large to show here", detail: "Open it on your Mac.")
                    case "missing": EmptyNote(title: "This file isn't there any more")
                    default: EmptyNote(title: "Can't preview this kind of file", detail: "Open it on your Mac.")
                    }
                } else if error == nil {
                    Placeholder(bars: [0.9, 0.8, 0.95, 0.6, 0.85, 0.7, 0.4]).padding(.top, 8).transition(.swap)
                }
            }
            .pageMargins()
            .frame(maxWidth: .infinity, alignment: .leading)
            .motion(Motion.fade, value: file != nil || image != nil || pdf != nil)
        }
        .tethrGround()
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        guard let backend = app.backend else { return }
        do {
            if ["png", "jpg", "jpeg", "gif", "webp"].contains(ext) {
                image = SafeImage.downsampled(try await backend.driveRaw(path: path))
                if image == nil { error = "That image didn't open." }
            } else if ext == "pdf" {
                pdf = PDFDocument(data: try await backend.driveRaw(path: path))
                if pdf == nil { error = "That PDF didn't open." }
            } else {
                file = try await backend.driveRead(path: path)
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func stripFrontMatter(_ s: String) -> String {
        guard s.hasPrefix("---\n"), let end = s.range(of: "\n---", range: s.index(s.startIndex, offsetBy: 4)..<s.endIndex) else { return s }
        return String(s[end.upperBound...]).trimmingCharacters(in: .newlines)
    }
}

struct CSVTable: View {
    var text: String

    var body: some View {
        let rows = CSV.parse(text)
        SidewaysScroll {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
                ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Text(verbatim: cell).font(i == 0 ? Typo.smallMedium : Typo.small).foregroundStyle(i == 0 ? Ink.text2 : Ink.text).lineLimit(2)
                        }
                    }
                    // VoiceOver reads a row at a time, each value with its column's name.
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(CSV.spoken(row: i, rows: rows))
                    if i == 0 { Divider().overlay(Ink.rim).accessibilityHidden(true) }
                }
            }
            .padding(12)
        }
        .inset()
        if rows.count >= CSV.maxRows {
            Text("The first \(CSV.maxRows - 1) rows. Open it on your Mac for the rest.").font(Typo.caption).foregroundStyle(Ink.text3)
        }
    }
}

/// A small CSV reader: quoted fields, "" inside quotes, line breaks inside quotes. Capped
/// so a huge or hostile file can't freeze the phone.
enum CSV {
    static let maxRows = 201

    /// One row as VoiceOver says it: the first is the columns' names; the rest pair each value with
    /// its column ("Row 3. Keyword: malaria pills, Volume: 1,900").
    /// Row numbers as a spreadsheet shows them (the header is row 1).
    static func spoken(row i: Int, rows: [[String]]) -> String {
        guard rows.indices.contains(i) else { return "" }
        if i == 0 { return TableWords.header(rows[0]) }
        return TableWords.row(i + 1, rows[i], columns: rows[0])
    }
    static let maxColumns = 30
    static let maxCell = 200

    static func parse(_ text: String) -> [[String]] {
        var rows: [[String]] = []
        var row: [String] = []
        var cell = ""
        var quoted = false
        var chars = text.makeIterator()
        var pending: Character? = nil

        func endCell() {
            if row.count < maxColumns { row.append(cell.count > maxCell ? String(cell.prefix(maxCell)) + "…" : cell) }
            cell = ""
        }
        func endRow() {
            endCell()
            if !(row.count == 1 && row[0].isEmpty) { rows.append(row) }
            row = []
        }

        while rows.count < maxRows, let ch = pending ?? chars.next() {
            pending = nil
            if quoted {
                if ch == "\"" {
                    if let next = chars.next() {
                        if next == "\"" { cell.append("\"") } else { quoted = false; pending = next }
                    } else { quoted = false }
                } else {
                    cell.append(ch)
                }
            } else if ch == "\"" && cell.isEmpty {
                quoted = true
            } else if ch == "," {
                endCell()
            } else if ch == "\n" || ch == "\r\n" || ch == "\r" {
                endRow()
            } else {
                cell.append(ch)
            }
        }
        if rows.count < maxRows && (!cell.isEmpty || !row.isEmpty) { endRow() }
        return rows
    }
}

/// Images from the Drive are decoded at most 2,048 pixels on a side (a small file can
/// claim a huge picture and run the phone out of memory).
enum SafeImage {
    static func downsampled(_ data: Data, maxPixel: Int = 2048) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// A PDF, as it is (PDFKit renders it; nothing in it runs).
struct PDFPreview: UIViewRepresentable {
    var document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.backgroundColor = .clear
        view.delegate = context.coordinator
        view.document = document
        return view
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    /// A link inside a PDF (which anyone could have written) doesn't open from here.
    final class Coordinator: NSObject, PDFViewDelegate {
        func pdfViewWillClick(onLink sender: PDFView, with url: URL) {}
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document { view.document = document }
    }
}
