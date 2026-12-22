#if os(iOS)
import UIKit
import UIKit.UIGestureRecognizerSubclass

@MainActor
final class AegisCanvasGestures: UIGestureRecognizer, UIGestureRecognizerDelegate {
    // The verified display reports DOM rectangles separately from canvas drawing coordinates.
    static let observe = """
        (() => {
          let pending = 0;
          let last = "[]";
          const dragEvent = /^(pointer|mouse|touch)(down|move|start)$/;
          function visibleRect(el) {
            if (!el || el.hidden) return null;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return null;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 ? {x: r.left, y: r.top, width: r.width, height: r.height} : null;
          }
          function sceneCanvasRect(scene) {
            if (!scene || scene.hidden || scene.querySelector(':scope > .lp-scene-note')) return null;
            return visibleRect(scene.querySelector(':scope > canvas.lp-scene-canvas'));
          }
          function report() {
            pending = 0;
            const root = document.querySelector('.lp-root:not([inert])');
            const canvasRects = [];
            const sceneRects = [];
            const svgRects = [];
            if (root) {
              const dragIds = new Set();
              if (root.querySelector('canvas[data-lp-on], svg[data-lp-on]')) {
                for (const {id, events} of (globalThis.__lpInspect?.() ?? [])) {
                  if (events.some(event => dragEvent.test(event))) dragIds.add(String(id));
                }
              }
              for (const canvas of root.querySelectorAll('canvas[data-lp-on]')) {
                if (!dragIds.has(canvas.getAttribute('data-lp-id'))) continue;
                const r = visibleRect(canvas);
                if (r) canvasRects.push(r);
              }
              for (const scene of root.querySelectorAll('lp-scene3d[orbit], lp-three-scene')) {
                const r = sceneCanvasRect(scene);
                if (r) sceneRects.push(r);
              }
              for (const svg of root.querySelectorAll('svg[data-lp-on]')) {
                if (svg.parentElement?.closest('svg') || !dragIds.has(svg.getAttribute('data-lp-id'))) continue;
                const r = visibleRect(svg);
                if (r) svgRects.push(r);
              }
            }
            // A 3D scene's row carries a fifth value, 1: a vertical drag that starts on it scrolls
            // the Host's list, and a sideways drag or a second finger turns the scene.
            const rects = [...canvasRects.map(r => [r, 0]), ...sceneRects.map(r => [r, 1]), ...svgRects.map(r => [r, 0])];
            const width = Math.max(1, window.innerWidth);
            const next = JSON.stringify(rects.slice(0, 16).map(([r, scene]) => {
              const row = [r.x / width, r.y / width, (r.x + r.width) / width, (r.y + r.height) / width];
              return scene ? [...row, 1] : row;
            }));
            if (next === last) return;
            last = next;
            window.webkit.messageHandlers.littlepressCanvasRegions.postMessage(next).catch(() => {});
          }
          function schedule() { if (!pending) pending = requestAnimationFrame(report); }
          new MutationObserver(schedule).observe(document.body, {subtree: true, childList: true,
            attributes: true, attributeFilter: ['data-lp-on', 'orbit', 'class', 'style', 'inert', 'hidden', 'width', 'height', 'pointer-events', 'visibility', 'display']});
          new ResizeObserver(schedule).observe(document.documentElement);
          window.addEventListener('resize', schedule);
          window.addEventListener('scroll', schedule, {passive: true});
          schedule();
        })()
        """

    /// Regions whose touches the program keeps from the first touch (drawing, dragging).
    private(set) var regions: [CGRect] = []
    /// 3D scene regions: sideways or with a second finger the touch turns the scene; vertical, it
    /// scrolls the Host's list.
    private(set) var sceneRegions: [CGRect] = []
    private var undecidedScene = false
    private var start = CGPoint.zero
    private let slop: CGFloat = 10
    private weak var initialTouch: UITouch?

    init() {
        super.init(target: nil, action: nil)
        delegate = self
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    func update(from message: String) {
        guard message.utf8.count <= 4096,
              let rows = try? JSONDecoder().decode([[CGFloat]].self, from: Data(message.utf8)),
              rows.count <= 16, rows.allSatisfy({ ($0.count == 4 || ($0.count == 5 && $0[4] == 1)) && $0.allSatisfy(\.isFinite) }) else {
            regions = []
            sceneRegions = []
            return
        }
        func rect(_ row: [CGFloat]) -> CGRect? {
            guard row[2] > row[0], row[3] > row[1] else { return nil }
            return CGRect(x: row[0], y: row[1], width: row[2] - row[0], height: row[3] - row[1])
        }
        regions = rows.filter { $0.count == 4 }.compactMap(rect)
        sceneRegions = rows.filter { $0.count == 5 }.compactMap(rect)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible else { return }
        guard let view, view.bounds.width > 0, let touch = touches.first else { state = .failed; return }
        let point = touch.location(in: view)
        let normalized = CGPoint(x: point.x / view.bounds.width, y: point.y / view.bounds.width)
        if regions.contains(where: { $0.contains(normalized) }) {
            initialTouch = touch
            state = .began
        } else if sceneRegions.contains(where: { $0.contains(normalized) }) {
            // Undecided until it moves: the list's scrolling still waits for this recognizer.
            initialTouch = touch
            undecidedScene = true
            start = point
        } else {
            state = .failed
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let initialTouch, touches.contains(initialTouch), let view else { return }
        guard undecidedScene else { state = .changed; return }
        // A second finger is a pinch, the scene's. Sideways turns the scene; vertical scrolls.
        if (event.allTouches?.count ?? 1) > 1 { undecidedScene = false; state = .began; return }
        let point = initialTouch.location(in: view)
        let dx = abs(point.x - start.x), dy = abs(point.y - start.y)
        if dx > slop && dx > dy { undecidedScene = false; state = .began }
        else if dy > slop { undecidedScene = false; state = .failed }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let initialTouch, touches.contains(initialTouch) else { return }
        // A tap on a scene never began: fail, so it stays the page's tap.
        state = undecidedScene ? .failed : .ended
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let initialTouch, touches.contains(initialTouch) else { return }
        state = undecidedScene ? .failed : .cancelled
    }

    override func reset() {
        initialTouch = nil
        undecidedScene = false
        super.reset()
    }

    // Ancestor scrolling waits for this hit test. WebKit still receives each touch itself.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        belongsToParentScrollView(other)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        !belongsToParentScrollView(other)
    }

    private func belongsToParentScrollView(_ other: UIGestureRecognizer) -> Bool {
        guard let scroll = other.view as? UIScrollView, let view else { return false }
        return scroll.panGestureRecognizer === other && view.isDescendant(of: scroll)
    }
}
#endif
