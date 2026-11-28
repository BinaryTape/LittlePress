package ai.littlepress.sdk.aegis

import android.graphics.RectF
import org.json.JSONArray

internal object AegisCanvasGestures {
    // Width-normalized viewport coordinates keep hit testing correct when canvas drawing units
    // differ from its displayed size. Read actual listeners from the verified display runtime.
    val observe = """
        (() => {
          let pending = 0;
          let last = "[]";
          const dragEvent = /^(pointer|mouse|touch)(down|move|start)${'$'}/;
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
            LittlePressAegisCanvasRegions.postMessage(next);
          }
          function schedule() { if (!pending) pending = requestAnimationFrame(report); }
          new MutationObserver(schedule).observe(document.body, {subtree: true, childList: true,
            attributes: true, attributeFilter: ['data-lp-on', 'orbit', 'class', 'style', 'inert', 'hidden', 'width', 'height', 'pointer-events', 'visibility', 'display']});
          new ResizeObserver(schedule).observe(document.documentElement);
          window.addEventListener('resize', schedule);
          window.addEventListener('scroll', schedule, {passive: true});
          schedule();
        })()
    """.trimIndent()

    fun decode(message: String): List<RectF> {
        if (message.length > 4096) return emptyList()
        return runCatching {
            val rows = JSONArray(message)
            require(rows.length() <= 16)
            List(rows.length()) { index ->
                val row = rows.getJSONArray(index)
                require(row.length() == 4)
                val values = FloatArray(4) { (row.get(it) as Number).toFloat() }
                require(values.all(Float::isFinite))
                RectF(values[0], values[1], values[2], values[3])
            }.filterNot(RectF::isEmpty)
        }.getOrElse { emptyList() }
    }
}
