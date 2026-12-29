package ai.littlepress.sdk.aegis

import android.graphics.RectF
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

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

    /** Regions whose touches the program keeps from the first touch (drawing, dragging). */
    fun decode(message: String): List<RectF> = parseRegions(message).filter { !it.second }.map { (v, _) -> RectF(v[0], v[1], v[2], v[3]) }

    /**
     * 3D scene regions: the touch is decided by its first movement. Sideways or with a second
     * finger it turns the scene; vertical, it scrolls the Host's list.
     */
    fun decodeScenes(message: String): List<RectF> = parseRegions(message).filter { it.second }.map { (v, _) -> RectF(v[0], v[1], v[2], v[3]) }

    /**
     * The observer's rows as `[left, top, right, bottom]` (width-normalized) and whether the row
     * is a 3D scene (a fifth value, 1). Empty rows are dropped; anything malformed yields nothing.
     */
    internal fun parseRegions(message: String): List<Pair<FloatArray, Boolean>> {
        if (message.length > 4096) return emptyList()
        return runCatching {
            val rows = Json.parseToJsonElement(message).jsonArray
            require(rows.size <= 16)
            rows.map { element ->
                val row = element.jsonArray
                require(row.size == 4 || (row.size == 5 && row[4].jsonPrimitive.double == 1.0))
                val values = FloatArray(4) { row[it].jsonPrimitive.double.toFloat() }
                require(values.all(Float::isFinite))
                values to (row.size == 5)
            }.filter { (v, _) -> v[2] > v[0] && v[3] > v[1] }
        }.getOrElse { emptyList() }
    }
}
