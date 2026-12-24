import SwiftUI
import UIKit

/// The chips above the examples; `all` shows the start of every kind.
private enum ExampleFilter: String, CaseIterable {
    case all, programs, widgets, answers, reports

    var title: String {
        switch self {
        case .all: cityWalkText("All", "全部")
        case .programs: cityWalkText("Programs", "小程序")
        case .widgets: cityWalkText("Widgets", "组件")
        case .answers: cityWalkText("Answers", "回答")
        case .reports: cityWalkText("Reports", "报告")
        }
    }
}

/// From iOS 26 a drag to the right anywhere on a page goes back, which takes a stroke on a canvas or
/// a turn of a 3D scene away from the program. In this stack only a drag from the screen's edge does.
private struct BackFromTheEdgeOnly: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) {}

    final class Controller: UIViewController {
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            if #available(iOS 26.0, *) { navigationController?.interactiveContentPopGestureRecognizer?.isEnabled = false }
        }
    }
}

/// 案例: everything packaged with the app, none of which needs a model.
@available(iOS 18.0, *)
struct ExamplesScreen: View {
    let isActive: Bool
    @EnvironmentObject private var navigator: DemoNavigator
    @State private var filter = ExampleFilter.all
    @State private var openGroups: Set<String> = []
    /// How many programs and answers 全部 shows before "all".
    private static let overviewPrograms = 4
    private static let overviewAnswers = 3

    var body: some View {
        NavigationStack(path: $navigator.examplePath) {
            Group {
                switch Examples.packaged {
                case .success(let examples): list(examples)
                case .failure(let error): ScrollView { ProblemCard(message: error.localizedDescription).padding(16) }
                }
            }
            .background(Shell.page)
            .background(BackFromTheEdgeOnly())
            .navigationTitle(DemoSection.examples.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarLeading) { SideMenuButton() } }
            .navigationDestination(for: ExampleRef.self) { ref in
                if case .success(let examples) = Examples.packaged, let title = examples.title(of: ref) {
                    // Paging swaps the example in place; a new identity starts it from the top.
                    ExampleDetail(examples: examples, ref: ref, title: title, isActive: isActive).id(ref)
                } else {
                    ProblemCard(message: cityWalkText("There is no example \(ref.kind.rawValue)/\(ref.id).", "没有 \(ref.kind.rawValue)/\(ref.id) 这个案例。")).padding(16)
                }
            }
        }
    }

    private func list(_ examples: Examples) -> some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(ExampleFilter.allCases, id: \.self) { item in chip(item) }
                }
                .padding(.horizontal, 16)
            }
            .scrollIndicators(.hidden)
            GeometryReader { screen in
                let width = screen.size.width
                let columns = width >= 1000 ? 5 : width >= 720 ? 4 : width >= 560 ? 3 : 2
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) { sections(examples, columns: columns) }
                        .padding(EdgeInsets(top: 4, leading: 16, bottom: 24, trailing: 16))
                }
                .accessibilityIdentifier("examples-list")
                // Another kind is another list, from its top.
                .id(filter)
            }
        }
    }

    @ViewBuilder private func sections(_ examples: Examples, columns: Int) -> some View {
        let all = filter == .all
        if all || filter == .programs {
            let programs = examples.index.programs
            if all { header(ExampleFilter.programs.title, count: programs.count) { filter = .programs } }
            tiles(all ? Array(programs.prefix(max(Self.overviewPrograms, columns))) : programs, columns: columns, kind: .program)
        }
        if all || filter == .widgets {
            if all { header(ExampleFilter.widgets.title) }
            tiles(examples.index.picturePresets, columns: 3, kind: .widget)
            // The groups are one block of rows; an open one has its widgets indented under it.
            block(examples.index.presetGroups) { group in
                groupRow(group)
                if openGroups.contains(group.id) {
                    ForEach(group.presets) { preset in
                        HairLine().padding(.leading, 32)
                        entryRow(preset, kind: .widget, indent: 16)
                    }
                }
            }
        }
        if all || filter == .answers {
            if all { header(ExampleFilter.answers.title, count: examples.answers.count) { filter = .answers } }
            block(all ? Array(examples.answers.prefix(Self.overviewAnswers)) : examples.answers) { entryRow($0, kind: .answer) }
        }
        if all || filter == .reports {
            if all { header(ExampleFilter.reports.title) }
            block(examples.reports) { entryRow($0, kind: .report) }
        }
    }

    private func chip(_ item: ExampleFilter) -> some View {
        let chosen = item == filter
        return Button { filter = item } label: {
            Text(item.title)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(chosen ? Shell.page : Shell.ink)
                .padding(.horizontal, 16)
                .frame(minHeight: 34)
                .background(chosen ? Shell.ink : Shell.fill, in: Capsule())
                // The pill is 34 pt tall; the touch target around it is 44 pt.
                .padding(.vertical, 5)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("filter-\(item.rawValue)")
    }

    private func header(_ title: String, count: Int? = nil, onMore: @escaping () -> Void = {}) -> some View {
        HStack {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            Spacer()
            if let count {
                Button(action: onMore) {
                    Text(cityWalkText("All \(count)", "全部 \(count)")).font(.subheadline).foregroundStyle(Shell.quiet).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .frame(minHeight: 48)
        .padding(.top, 4)
    }

    private func tiles(_ entries: [ExampleEntry], columns: Int, kind: ExampleKind) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: columns), spacing: 12) {
            ForEach(entries) { entry in
                PictureTile(id: entry.id, title: entry.title.text) { open(ExampleRef(kind: kind, id: entry.id)) }
            }
        }
        .padding(.bottom, 12)
    }

    /// `entries` in one filled block with rounded ends and hairlines between the rows.
    private func block<Entry: Identifiable, Row: View>(_ entries: [Entry], @ViewBuilder row: @escaping (Entry) -> Row) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                if index > 0 { HairLine().padding(.leading, 16) }
                row(entry)
            }
        }
        .background(Shell.fill, in: RoundedRectangle(cornerRadius: 14))
        .padding(.bottom, 12)
    }

    private func groupRow(_ group: PresetGroup) -> some View {
        let open = openGroups.contains(group.id)
        return Button {
            if open { openGroups.remove(group.id) } else { openGroups.insert(group.id) }
        } label: {
            HStack(spacing: 8) {
                Text(group.title.text).frame(maxWidth: .infinity, alignment: .leading)
                Text("\(group.presets.count)").font(.subheadline).foregroundStyle(Shell.quiet)
                Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(Shell.quiet).rotationEffect(.degrees(open ? 180 : 0))
            }
            .rowPadding()
        }
        .buttonStyle(.plain)
        .accessibilityValue(open ? cityWalkText("Expanded", "已展开") : cityWalkText("Collapsed", "已收起"))
        .accessibilityIdentifier("group-\(group.id)")
    }

    private func entryRow(_ entry: ExampleEntry, kind: ExampleKind, indent: CGFloat = 0) -> some View {
        Button { open(ExampleRef(kind: kind, id: entry.id)) } label: {
            HStack(spacing: 12) {
                Text(entry.title.text).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Shell.quiet)
            }
            .padding(.leading, indent)
            .rowPadding()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("example-\(entry.id)")
    }

    private func open(_ ref: ExampleRef) { navigator.examplePath = [ref] }
}

private extension View {
    func rowPadding() -> some View { padding(.horizontal, 16).padding(.vertical, 12).frame(minHeight: 48).contentShape(Rectangle()) }
}

/// An example worth a picture: its thumbnail with the title under it.
@available(iOS 18.0, *)
struct PictureTile: View {
    let id: String
    let title: String
    let action: () -> Void
    @State private var picture: UIImage?

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                Shell.fill
                    .aspectRatio(4 / 3, contentMode: .fit)
                    .overlay { if let picture { Image(uiImage: picture).resizable().scaledToFill() } }
                    .clipShape(RoundedRectangle(cornerRadius: 14))
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                    // The hairline keeps a picture with a white background apart from the page.
                    .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Shell.line))
                Text(title).font(.subheadline).lineLimit(2).multilineTextAlignment(.leading).padding(.horizontal, 2)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier("example-\(id)")
        .task(id: id) { picture = await Self.thumbnail(id) }
    }

    /// `examples/thumbnails/<id>.webp`, decoded off the main thread.
    private nonisolated static func thumbnail(_ id: String) async -> UIImage? {
        guard let url = Bundle.main.url(forResource: "examples/thumbnails/\(id)", withExtension: "webp"),
              let image = UIImage(contentsOfFile: url.path) else { return nil }
        return await image.byPreparingForDisplay()
    }
}
