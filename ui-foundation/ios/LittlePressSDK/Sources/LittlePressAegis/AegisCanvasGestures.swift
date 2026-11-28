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
              for (const scene of root.querySelectorAll('lp-scene3d[orbit]')) {
                const r = sceneCanvasRect(scene);
                if (r) sceneRects.push(r);
              }
              for (const svg of root.querySelectorAll('svg[data-lp-on]')) {
                if (svg.parentElement?.closest('svg') || !dragIds.has(svg.getAttribute('data-lp-id'))) continue;
                const r = visibleRect(svg);
                if (r) svgRects.push(r);
              }
            }
            const rects = [...canvasRects, ...sceneRects, ...svgRects];
            const width = Math.max(1, window.innerWidth);
            const next = JSON.stringify(rects.slice(0, 16).map(r =>
              [r.x / width, r.y / width, (r.x + r.width) / width, (r.y + r.height) / width]));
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

    private(set) var regions: [CGRect] = []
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
              rows.count <= 16, rows.allSatisfy({ $0.count == 4 && $0.allSatisfy(\.isFinite) }) else {
            regions = []
            return
        }
        regions = rows.compactMap { row in
            guard row[2] > row[0], row[3] > row[1] else { return nil }
            return CGRect(x: row[0], y: row[1], width: row[2] - row[0], height: row[3] - row[1])
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible else { return }
        guard let view, view.bounds.width > 0, let touch = touches.first else { state = .failed; return }
        let point = touch.location(in: view)
        let normalized = CGPoint(x: point.x / view.bounds.width, y: point.y / view.bounds.width)
        guard regions.contains(where: { $0.contains(normalized) }) else { state = .failed; return }
        initialTouch = touch
        state = .began
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        if let initialTouch, touches.contains(initialTouch) { state = .changed }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        if let initialTouch, touches.contains(initialTouch) { state = .ended }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        if let initialTouch, touches.contains(initialTouch) { state = .cancelled }
    }

    override func reset() {
        initialTouch = nil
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
