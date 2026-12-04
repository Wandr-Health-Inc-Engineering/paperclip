import SwiftUI

/// One block of Markdown. Inline styling (bold, italic, code, links) is left to
/// AttributedString; blocks are parsed here so answers read like the web chat.
enum MarkdownBlock: Equatable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case bullets([String])
    case numbered([String])
    case quote(String)
    case code(String)
    case table(header: [String], rows: [[String]])
    case rule
}

enum MarkdownParser {
    /// Most text one view renders; past it, the rest is cut with a note (a runaway or
    /// hostile answer can't freeze the phone).
    static let maxCharacters = 40_000
    static let maxTableRows = 200
    static let maxTableColumns = 20

    private final class Box { let blocks: [MarkdownBlock]; init(_ b: [MarkdownBlock]) { blocks = b } }
    private static let cache: NSCache<NSString, Box> = {
        let c = NSCache<NSString, Box>()
        c.countLimit = 200
        c.totalCostLimit = 8_000_000  // about 8 MB of text
        return c
    }()

    /// Parsed once per distinct text (chat polls redraw often; old answers don't change). Keyed by the
    /// capped text, so a giant answer is never kept whole. While an answer streams, only the part after
    /// its last finished block is parsed again: the finished part is the same text every time, so it
    /// comes from the cache (a blank line closes every block, unless a code fence is still open).
    static func cachedBlocks(_ source: String) -> [MarkdownBlock] {
        let capped = capped(source)
        let key = capped as NSString
        if let hit = cache.object(forKey: key) { return hit.blocks }
        let parsed: [MarkdownBlock]
        if let split = settledSplit(capped) {
            let head = String(capped[..<split])
            let headBlocks: [MarkdownBlock]
            if let hit = cache.object(forKey: head as NSString) {
                headBlocks = hit.blocks
            } else {
                headBlocks = parse(head)
                cache.setObject(Box(headBlocks), forKey: head as NSString, cost: head.utf16.count * 2)
            }
            parsed = headBlocks + parse(String(capped[split...]))
        } else {
            parsed = parse(capped)
        }
        cache.setObject(Box(parsed), forKey: key, cost: key.length * 2)
        return parsed
    }

    /// Text past the limit is cut with a note.
    static func capped(_ source: String) -> String {
        source.count > maxCharacters
            ? String(source.prefix(maxCharacters)) + "\n\n_The rest is too long to show on the phone. Open it in tethr on your Mac._"
            : source
    }

    /// Where the finished blocks end: just after the last blank line that isn't inside a code fence,
    /// with something after it. nil when there is no such place.
    static func settledSplit(_ text: String) -> String.Index? {
        guard let blank = text.range(of: "\n\n", options: .backwards), blank.upperBound < text.endIndex else { return nil }
        let head = text[..<blank.upperBound]
        let fences = head.split(separator: "\n", omittingEmptySubsequences: false).filter {
            $0.trimmingCharacters(in: .whitespaces).hasPrefix("```")
        }.count
        return fences % 2 == 0 ? blank.upperBound : nil
    }

    /// The blocks of `input`, cut at the limit.
    static func blocks(_ input: String) -> [MarkdownBlock] { parse(capped(input)) }

    /// The blocks of text already cut to the limit.
    private static func parse(_ source: String) -> [MarkdownBlock] {
        var out: [MarkdownBlock] = []
        var para: [String] = []
        var bullets: [String] = []
        var numbered: [String] = []
        var quote: [String] = []
        var table: [[String]] = []
        var code: [String]? = nil

        func flush() {
            if !para.isEmpty { out.append(.paragraph(para.joined(separator: "\n"))); para = [] }
            if !bullets.isEmpty { out.append(.bullets(bullets)); bullets = [] }
            if !numbered.isEmpty { out.append(.numbered(numbered)); numbered = [] }
            if !quote.isEmpty { out.append(.quote(quote.joined(separator: "\n"))); quote = [] }
            if !table.isEmpty {
                // Drop only the |---|:--:| separator row (every cell dashes and colons, with a dash).
                let rows = table.filter { row in
                    !(row.allSatisfy { cell in !cell.isEmpty && cell.allSatisfy { "-: ".contains($0) } } && row.contains { $0.contains("-") })
                }
                .prefix(maxTableRows + 1)
                .map { Array($0.prefix(maxTableColumns)) }
                if let header = rows.first { out.append(.table(header: header, rows: Array(rows.dropFirst()))) }
                table = []
            }
        }

        for rawLine in source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
            let line = rawLine
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if var c = code {
                if trimmed.hasPrefix("```") { out.append(.code(c.joined(separator: "\n"))); code = nil }
                else { c.append(line); code = c }
                continue
            }
            if trimmed.hasPrefix("```") { flush(); code = []; continue }
            if trimmed.isEmpty { flush(); continue }
            if trimmed == "---" || trimmed == "***" || trimmed == "___" { flush(); out.append(.rule); continue }
            if let h = heading(trimmed) { flush(); out.append(h); continue }
            if trimmed.hasPrefix("|") && trimmed.hasSuffix("|") && trimmed.count > 1 {
                if !para.isEmpty || !bullets.isEmpty || !numbered.isEmpty || !quote.isEmpty { flush() }
                table.append(trimmed.dropFirst().dropLast().split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) })
                continue
            } else if !table.isEmpty { flush() }
            if let item = bullet(trimmed) {
                if !para.isEmpty || !numbered.isEmpty || !quote.isEmpty { flush() }
                bullets.append(item); continue
            }
            if let item = numberedItem(trimmed) {
                if !para.isEmpty || !bullets.isEmpty || !quote.isEmpty { flush() }
                numbered.append(item); continue
            }
            if trimmed.hasPrefix(">") {
                if !para.isEmpty || !bullets.isEmpty || !numbered.isEmpty { flush() }
                quote.append(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces)); continue
            }
            if (!bullets.isEmpty || !numbered.isEmpty) && line.hasPrefix("  ") {
                // A wrapped list item continues the last one.
                if !bullets.isEmpty { bullets[bullets.count - 1] += " " + trimmed } else { numbered[numbered.count - 1] += " " + trimmed }
                continue
            }
            if !bullets.isEmpty || !numbered.isEmpty || !quote.isEmpty { flush() }
            para.append(trimmed)
        }
        if let c = code { out.append(.code(c.joined(separator: "\n"))) }
        flush()
        return out
    }

    private static func heading(_ line: String) -> MarkdownBlock? {
        let hashes = line.prefix(while: { $0 == "#" }).count
        guard (1...6).contains(hashes), line.dropFirst(hashes).first == " " else { return nil }
        return .heading(level: hashes, text: String(line.dropFirst(hashes + 1)))
    }

    private static func bullet(_ line: String) -> String? {
        for marker in ["- ", "* ", "+ ", "• "] where line.hasPrefix(marker) {
            var item = String(line.dropFirst(marker.count))
            if item.hasPrefix("[ ] ") { item = "☐ " + item.dropFirst(4) }
            if item.hasPrefix("[x] ") || item.hasPrefix("[X] ") { item = "☑ " + item.dropFirst(4) }
            return item
        }
        return nil
    }

    private static func numberedItem(_ line: String) -> String? {
        let digits = line.prefix(while: { $0.isNumber })
        guard !digits.isEmpty, digits.count <= 3 else { return nil }
        let rest = line.dropFirst(digits.count)
        guard rest.hasPrefix(". ") || rest.hasPrefix(") ") else { return nil }
        return String(rest.dropFirst(2))
    }

    private final class InlineBox { let value: AttributedString; init(_ v: AttributedString) { value = v } }
    private static let inlineCache: NSCache<NSString, InlineBox> = {
        let c = NSCache<NSString, InlineBox>()
        c.countLimit = 2_000
        c.totalCostLimit = 8_000_000
        return c
    }()

    /// `inline`, parsed once per distinct text (a streaming answer redraws its finished lines often).
    static func cachedInline(_ text: String) -> AttributedString {
        let key = text as NSString
        if let hit = inlineCache.object(forKey: key) { return hit.value }
        let value = inline(text)
        inlineCache.setObject(InlineBox(value), forKey: key, cost: key.length * 4)
        return value
    }

    /// Inline Markdown as an AttributedString; plain text if it doesn't parse.
    /// Only web links stay tappable.
    static func inline(_ text: String) -> AttributedString {
        var options = AttributedString.MarkdownParsingOptions()
        options.interpretedSyntax = .inlineOnlyPreservingWhitespace
        options.failurePolicy = .returnPartiallyParsedIfPossible
        guard var attributed = try? AttributedString(markdown: text, options: options) else { return AttributedString(text) }
        for run in attributed.runs {
            if let url = run.link, !LinkPolicy.isOpenable(url) {
                attributed[run.range].link = nil
            }
            if run.link != nil {
                attributed[run.range].underlineStyle = .single
            }
            if run.inlinePresentationIntent?.contains(.code) == true {
                attributed[run.range].font = Typo.mono
                attributed[run.range].backgroundColor = Ink.inset
            }
        }
        return attributed
    }
}

/// An answer laid out for drawing: each block's pieces of text with where they start in the whole
/// answer, so a reveal can draw it piece by piece. Pieces are counted with one character between them,
/// so `plain` (the pieces joined by line breaks) lines up with the offsets.
struct MarkdownLayout {
    struct Piece {
        var text: AttributedString
        var start: Int
        var length: Int
        /// The words alone, for what VoiceOver reads.
        var plain: String { String(text.characters) }
    }

    enum Block {
        case heading(level: Int, Piece)
        case paragraph(Piece)
        case bullets([(marker: Piece, item: Piece)])
        case numbered([(marker: Piece, item: Piece)])
        case quote(Piece)
        case code(String, Piece)
        case table(header: [Piece], rows: [[Piece]])
        case rule
    }

    var blocks: [Block] = []
    /// Characters in the whole answer (with the gaps between pieces).
    var total = 0
    /// The pieces' text joined by line breaks: where the words end.
    var plain: [Character] = []

    init(_ source: [MarkdownBlock]) {
        for block in source {
            switch block {
            case let .heading(level, text): blocks.append(.heading(level: level, piece(MarkdownParser.cachedInline(text))))
            case let .paragraph(text): blocks.append(.paragraph(piece(MarkdownParser.cachedInline(text))))
            case let .bullets(items):
                blocks.append(.bullets(items.map { (piece(AttributedString("•")), piece(MarkdownParser.cachedInline($0))) }))
            case let .numbered(items):
                blocks.append(.numbered(items.enumerated().map { i, item in (piece(AttributedString("\(i + 1).")), piece(MarkdownParser.cachedInline(item))) }))
            case let .quote(text): blocks.append(.quote(piece(MarkdownParser.cachedInline(text))))
            case let .code(text): blocks.append(.code(text, piece(AttributedString(text))))
            case let .table(header, rows):
                let h = header.map { piece(MarkdownParser.cachedInline($0)) }
                let r = rows.map { $0.map { piece(MarkdownParser.cachedInline($0)) } }
                blocks.append(.table(header: h, rows: r))
            case .rule: blocks.append(.rule)
            }
        }
    }

    private mutating func piece(_ text: AttributedString) -> Piece {
        let characters = Array(String(text.characters))
        if !plain.isEmpty { plain.append("\n"); total += 1 }
        let p = Piece(text: text, start: total, length: characters.count)
        plain.append(contentsOf: characters)
        total += characters.count
        return p
    }

    private final class Box { let layout: MarkdownLayout; init(_ l: MarkdownLayout) { layout = l } }
    private static let cache: NSCache<NSString, Box> = {
        let c = NSCache<NSString, Box>()
        c.countLimit = 100
        c.totalCostLimit = 8_000_000
        return c
    }()

    /// The layout of `text`, made once per distinct text. Keyed by the capped text (what the layout
    /// is made of, so a hostile answer can't fill the cache with copies past the cap), and costed by
    /// what the layout holds: its characters, and the text and spans of its pieces.
    static func of(_ text: String) -> MarkdownLayout {
        let key = MarkdownParser.capped(text) as NSString
        if let hit = cache.object(forKey: key) { return hit.layout }
        let layout = MarkdownLayout(MarkdownParser.cachedBlocks(text))
        cache.setObject(Box(layout), forKey: key, cost: key.length * 2 + layout.total * 40)
        return layout
    }
}

/// Renders Markdown blocks. Images are never loaded (as on the web: an image in
/// model text could carry data out in its address); their alt text shows instead.
/// With a `reveal`, the text is drawn only as far as the reveal has got (StreamingAnswer).
struct MarkdownView: View {
    var text: String
    var compact = false
    var reveal: RevealProgress? = nil

    var body: some View {
        let layout = MarkdownLayout.of(text)
        VStack(alignment: .leading, spacing: compact ? 6 : 10) {
            ForEach(Array(layout.blocks.enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .tint(Ink.text)
    }

    private func text(_ piece: MarkdownLayout.Piece) -> Text { Text(piece.text) }

    @ViewBuilder
    private func view(for block: MarkdownLayout.Block) -> some View {
        switch block {
        case let .heading(level, piece):
            text(piece)
                .font(level <= 1 ? Typo.heading : level == 2 ? Typo.title : Typo.bodyMedium)
                .foregroundStyle(Ink.text)
                .reveal(reveal, start: piece.start, length: piece.length)
                .padding(.top, compact ? 2 : 4)
                .accessibilityAddTraits(.isHeader)
        case let .paragraph(piece):
            text(piece).font(Typo.body).foregroundStyle(Ink.text).reveal(reveal, start: piece.start, length: piece.length)
                .lineSpacing(3)
        case let .bullets(items):
            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        text(item.marker).font(Typo.body).foregroundStyle(Ink.text2)
                            .reveal(reveal, start: item.marker.start, length: item.marker.length)
                            .accessibilityHidden(true)
                        text(item.item).font(Typo.body).foregroundStyle(Ink.text).reveal(reveal, start: item.item.start, length: item.item.length)
                            .lineSpacing(3)
                            .modifier(TaskBoxWords(plain: String(item.item.text.characters)))
                    }
                }
            }
        case let .numbered(items):
            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        text(item.marker).font(Typo.body.monospacedDigit()).foregroundStyle(Ink.text2)
                            .reveal(reveal, start: item.marker.start, length: item.marker.length)
                        text(item.item).font(Typo.body).foregroundStyle(Ink.text).reveal(reveal, start: item.item.start, length: item.item.length)
                            .lineSpacing(3)
                    }
                }
            }
        case let .quote(piece):
            HStack(spacing: 10) {
                Rectangle().fill(Ink.rimStrong).frame(width: 2)
                text(piece).font(Typo.body).foregroundStyle(Ink.text2)
                    .reveal(reveal, start: piece.start, length: piece.length)
            }
        case let .code(code, piece):
            SidewaysScroll {
                Text(verbatim: code).font(Typo.mono).foregroundStyle(Ink.text)
                    .reveal(reveal, start: piece.start, length: piece.length)
                    .padding(12)
            }
            .inset()
        case let .table(header, rows):
            SidewaysScroll {
                Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 8) {
                    let names = header.map(\.plain)
                    // VoiceOver reads a row at a time, each value with its column's name (on the row's
                    // first cell; a modifier on a GridRow itself would break the grid).
                    GridRow {
                        ForEach(Array(header.enumerated()), id: \.offset) { j, cell in
                            text(cell).font(Typo.smallMedium).foregroundStyle(Ink.text2)
                                .reveal(reveal, start: cell.start, length: cell.length)
                                .accessibilityLabel(TableWords.header(names))
                                .accessibilityHidden(j != 0)
                        }
                    }
                    Divider().overlay(Ink.rim).accessibilityHidden(true)
                    ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { j, cell in
                                text(cell).font(Typo.small).foregroundStyle(Ink.text)
                                    .reveal(reveal, start: cell.start, length: cell.length)
                                    .accessibilityLabel(TableWords.row(i + 1, row.map(\.plain), columns: names))
                                    .accessibilityHidden(j != 0)
                            }
                        }
                    }
                }
                .padding(12)
            }
            .inset()
        case .rule:
            Divider().overlay(Ink.rim)
        }
    }
}

/// A task-list item reads "Done: …" or "Not done: …", not "ballot box with check".
private struct TaskBoxWords: ViewModifier {
    var plain: String

    func body(content: Content) -> some View {
        if let words = Self.words(plain) {
            content.accessibilityLabel(words)
        } else {
            content
        }
    }

    static func words(_ plain: String) -> String? {
        if plain.hasPrefix("☐ ") { return "Not done: " + plain.dropFirst(2) }
        if plain.hasPrefix("☑ ") { return "Done: " + plain.dropFirst(2) }
        return nil
    }
}
