package ai.littlepress.sdk.aegis

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.content.res.ColorStateList
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

internal class AegisConfirmationText(locale: String) {
    private val chinese = Regex("^zh(?:-|_|$)", RegexOption.IGNORE_CASE).containsMatchIn(locale)
    val needed = if (chinese) "需要你确认" else "Your confirmation is needed"
    val cancel = if (chinese) "取消" else "Cancel"
    val confirm = if (chinese) "确认" else "Confirm"
    val openLink = if (chinese) "打开链接" else "Open link"
    val programContent = if (chinese) "来自程序的内容" else "From the program"
    fun open(url: String) = if (chinese) "打开 $url？" else "Open $url?"
}

/**
 * The SDK's own confirmation, a native layer drawn over the program's WebView and never inside
 * it, or the content of a native dialog when the program view is too short. It must not look like
 * anything the program draws: a tinted, bordered panel with its own "confirmation needed" heading
 * and a filled primary button. All text is plain; program text sits in a separate quoted block.
 * Over the program it covers it completely and takes every touch. The title is pinned above the
 * details and the buttons come last, so a tight layout clips the buttons before the title.
 */
@SuppressLint("ViewConstructor")
internal class AegisConfirmationBar(
    context: Context,
    prompt: AegisConfirmationPrompt,
    environment: AegisEnvironment,
) : FrameLayout(context) {
    private val text = AegisConfirmationText(environment.locale)
    private val dark = environment.theme == "dark"
    private val ink = Color.parseColor(if (dark) "#fafafa" else "#18181b")
    private val panel = LinearLayout(context)
    private val notice: TextView
    private val heading: TextView
    private val body: LinearLayout
    private val buttons: LinearLayout

    init {
        val content = prompt.content
        val title = if (content.link) text.open(content.title) else content.title
        // Over the program, an opaque page colour hides it entirely; the panel sits on top.
        setBackgroundColor(if (dark) Color.parseColor("#18181b") else Color.WHITE)
        accessibilityPaneTitle = text.needed
        filterTouchesWhenObscured = true
        panel.orientation = LinearLayout.VERTICAL
        panel.background = GradientDrawable().apply {
            setColor(Color.parseColor(if (dark) "#27272a" else "#f4f4f5"))
            setStroke(dp(2), Color.parseColor(if (dark) "#a1a1aa" else "#3f3f46"))
            cornerRadius = dp(8).toFloat()
        }
        panel.setPadding(dp(16), dp(12), dp(16), dp(12))
        notice = line(text.needed, bold = true, size = 14f)
        panel.addView(notice)
        heading = line(title, bold = true).apply {
            isAccessibilityHeading = true
            // Initial focus goes here, never to Confirm, so a held key cannot accept.
            isFocusable = true
            isFocusableInTouchMode = true
        }
        panel.addView(heading, spaced(4))
        body = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        for (field in content.fields) body.addView(line("${field.label}: ${field.text}"), spaced())
        if (content.programText.isNotEmpty()) {
            val quoted = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
            quoted.addView(View(context).apply { setBackgroundColor(ink) }, LinearLayout.LayoutParams(dp(3), LayoutParams.MATCH_PARENT))
            val lines = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(8), 0, 0, 0) }
            lines.addView(line(text.programContent, bold = true))
            for (entry in content.programText) {
                lines.addView(line(entry.label), spaced())
                lines.addView(line(entry.text))
            }
            quoted.addView(lines, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
            body.addView(quoted, spaced())
        }
        // Long text scrolls inside the panel; nothing is truncated.
        panel.addView(ScrollView(context).apply { addView(body) }, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        buttons = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END }
        buttons.addView(button(text.cancel, primary = false) { prompt.cancel() })
        buttons.addView(button(if (content.link) text.openLink else text.confirm, primary = true, AcceptButton(context)) { prompt.confirm() },
            LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8) })
        panel.addView(buttons, spaced())
        addView(panel, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    }

    /** In a dialog the panel itself is the window's content, inset from the screen edges. */
    fun useAsDialogContent() {
        background = null
        setPadding(dp(16), 0, dp(16), 0)
        panel.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
    }

    /**
     * Whether a bar of this size shows the whole title, the buttons, and at least two lines of what
     * is being confirmed (all of it, if shorter). Below that the SDK uses a dialog instead.
     */
    fun fits(width: Int, height: Int): Boolean {
        if (width <= 0 || height <= 0) return false
        val inner = MeasureSpec.makeMeasureSpec((width - panel.paddingLeft - panel.paddingRight).coerceAtLeast(0), MeasureSpec.EXACTLY)
        val free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        for (part in listOf(notice, heading, body, buttons)) part.measure(inner, free)
        val details = minOf(body.measuredHeight, dp(8) + 2 * heading.lineHeight)
        return panel.paddingTop + notice.measuredHeight + dp(4) + heading.measuredHeight + details +
            dp(8) + buttons.measuredHeight + panel.paddingBottom <= height
    }

    /** Move input and TalkBack focus to the title, and ask scrolling parents to show the bar. */
    fun focusInitially() {
        heading.requestFocus()
        post {
            heading.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
            requestRectangleOnScreen(Rect(0, 0, width, height), false)
        }
    }

    /** Whether TalkBack's focus is on something inside the bar; read it before the bar is removed. */
    fun hasAccessibilityFocus(): Boolean {
        fun inside(view: View): Boolean = view.createAccessibilityNodeInfo().isAccessibilityFocused ||
            (view is ViewGroup && (0 until view.childCount).any { inside(view.getChildAt(it)) })
        return inside(this)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean = true

    private fun line(value: String, bold: Boolean = false, size: Float = 16f) = TextView(context).apply {
        // A String is never parsed as HTML, and no links are detected.
        text = value
        textSize = size
        setTextColor(ink)
        setLineSpacing(0f, 1.2f)
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    /** Confirm is the filled primary button; Cancel is outlined. Both show a ring while focused. */
    private fun button(label: String, primary: Boolean, view: Button = Button(context), onClick: () -> Unit) = view.apply {
        val labelColor = if (!primary) ink else if (dark) Color.parseColor("#18181b") else Color.WHITE
        fun shape() = GradientDrawable().apply {
            cornerRadius = dp(4).toFloat()
            setColor(if (primary) ink else Color.TRANSPARENT)
            setStroke(dp(1), ink)
        }
        val ring = LayerDrawable(arrayOf(GradientDrawable().apply { cornerRadius = dp(6).toFloat(); setStroke(dp(2), ink) }, shape()))
            .apply { setLayerInset(1, dp(3), dp(3), dp(3), dp(3)) }
        val states = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), ring)
            addState(intArrayOf(), InsetDrawable(shape(), dp(3)))
        }
        background = RippleDrawable(ColorStateList.valueOf((labelColor and 0xffffff) or (0x40 shl 24)), states, null)
        stateListAnimator = null
        setPadding(dp(16), dp(10), dp(16), dp(10))
        minHeight = dp(48)
        minimumHeight = dp(48)
        text = label
        isAllCaps = false
        setTextColor(labelColor)
        if (primary) setTypeface(typeface, Typeface.BOLD)
        filterTouchesWhenObscured = true
        setOnClickListener { onClick() }
    }

    private fun spaced(top: Int = 8) = LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}

/** The same panel in a native dialog, for a program view too short to show it. Back and a touch outside cancel. */
internal fun confirmationDialog(context: Context, bar: AegisConfirmationBar, onCancel: () -> Unit): Dialog = Dialog(context).apply {
    requestWindowFeature(Window.FEATURE_NO_TITLE)
    bar.useAsDialogContent()
    setContentView(bar, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    setCanceledOnTouchOutside(true)
    setOnCancelListener { onCancel() }
}

/**
 * Confirm and "Open link" drop a touch while any other window covers this one, even partly: an
 * overlay could hide the title and details and leave only this button showing (tapjacking).
 * minSdk 29 has both flags. Cancel keeps the platform's filter for a fully obscured window.
 */
@SuppressLint("ViewConstructor", "AppCompatCustomView")
private class AcceptButton(context: Context) : Button(context) {
    override fun onFilterTouchEventForSecurity(event: MotionEvent): Boolean =
        event.flags and (MotionEvent.FLAG_WINDOW_IS_OBSCURED or MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED) == 0 &&
            super.onFilterTouchEventForSecurity(event)
}
