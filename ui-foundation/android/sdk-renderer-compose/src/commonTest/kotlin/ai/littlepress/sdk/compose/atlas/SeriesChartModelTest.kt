package ai.littlepress.sdk.compose.atlas

import kotlin.test.*
import kotlinx.serialization.json.*

/** Geometry and text of the multi-series charts, on the same rules as the Web renderer. */
class SeriesChartModelTest {
    private fun rows(vararg values: Pair<String, List<Int?>>, labels: List<String>): List<JsonObject> =
        labels.mapIndexed { index, label ->
            buildJsonObject {
                put("label", label)
                values.forEach { (field, column) -> column[index]?.let { put(field, it) } }
            }
        }

    private val campaign = rows(
        "this_week" to listOf(4820, 3960, 2570),
        "last_week" to listOf(4110, 3840, 1980),
        labels = listOf("Paid search", "Organic", "Social"),
    )

    private fun model(
        items: List<JsonObject> = campaign,
        fields: List<String> = listOf("this_week", "last_week"),
        names: List<String> = listOf("This week", "Last week"),
        labelField: String? = "label",
    ) = readSeriesChart(items, labelField, fields, names)

    @Test fun readsTheNamedFieldsAndNothingElse() {
        val chart = assertNotNull(model())
        assertEquals(listOf("Paid search", "Organic", "Social"), chart.labels)
        assertEquals(listOf("this_week", "last_week"), chart.series.map { it.field })
        assertEquals(listOf("This week", "Last week"), chart.series.map { it.label })
        assertEquals(listOf(4820.0, 3960.0, 2570.0), chart.series[0].values)
        // A field that is not named is never drawn, whatever it holds.
        val withId = campaign.map { JsonObject(it + ("id" to JsonPrimitive(7))) }
        assertEquals(2, assertNotNull(readSeriesChart(withId, "label", listOf("this_week", "last_week"), emptyList())).series.size)
    }

    @Test fun seriesNamesOnlyApplyWhenEveryFieldHasOne() {
        val partial = assertNotNull(model(names = listOf("This week")))
        assertEquals(listOf("this_week", "last_week"), partial.series.map { it.label })
    }

    @Test fun missingNumbersLeaveAGapInsteadOfAZero() {
        val sparse = rows("chat" to listOf(610, null, 742), labels = listOf("W33", "W34", "W35"))
        val chart = assertNotNull(readSeriesChart(sparse, "label", listOf("chat"), emptyList()))
        assertEquals(listOf(610.0, null, 742.0), chart.series[0].values)
        assertEquals(2, barRows(chart, BarVariant.Grouped).sumOf { it.segments.size })
    }

    @Test fun aColumnIsSquareOnTheZeroLineAndRoundedOnlyOnItsFreeEnd() {
        val items = rows(
            "previous" to listOf(2100, 300, 0),
            "current" to listOf(2320, -620, 40),
            labels = listOf("Organic", "Paid ads", "Flat"),
        )
        val chart = assertNotNull(readSeriesChart(items, "label", listOf("previous", "current"), emptyList()))
        val grouped = barRows(chart, BarVariant.Grouped)
        // Positive columns round their top, the negative one its bottom, and a zero column has
        // no length to round.
        assertEquals(
            listOf(listOf(BarEnd.Top, BarEnd.Top), listOf(BarEnd.Top, BarEnd.Bottom), listOf(null, BarEnd.Top)),
            grouped.map { row -> row.segments.map { roundedBarEnd(row, it, BarVariant.Grouped) } },
        )
        val paid = grouped[1].segments[1]
        assertEquals(axisFraction(chart, 0.0), paid.start + paid.size, 0.0001f, "the negative column hangs from the zero line")
    }

    @Test fun aStackRoundsOnlyItsOutermostSegmentOnEachSideOfZero() {
        val items = rows(
            "gross" to listOf(900, 700, 0, 400),
            "refunds" to listOf(-240, 0, -300, 300),
            "fees" to listOf(-120, -90, 0, 0),
            labels = listOf("Mon", "Tue", "Wed", "Thu"),
        )
        val chart = assertNotNull(readSeriesChart(items, "label", listOf("gross", "refunds", "fees"), emptyList()))
        val stacked = barRows(barChartModel(chart, BarVariant.Stacked), BarVariant.Stacked)
        assertEquals(
            listOf(
                listOf(BarEnd.Top, null, BarEnd.Bottom),
                listOf(BarEnd.Top, null, BarEnd.Bottom),
                listOf(null, BarEnd.Bottom, null),
                listOf(null, BarEnd.Top, null),
            ),
            stacked.map { row -> row.segments.map { roundedBarEnd(row, it, BarVariant.Stacked) } },
        )
    }

    @Test fun groupedBarsAllGrowFromZeroAndStackedBarsSitOnTopOfEachOther() {
        val chart = assertNotNull(model())
        val grouped = barRows(barChartModel(chart, BarVariant.Grouped), BarVariant.Grouped)
        assertTrue(grouped.all { row -> row.segments.all { it.start == 0f } })
        assertTrue(grouped[0].segments[0].size > grouped[0].segments[1].size)

        val stackedModel = barChartModel(chart, BarVariant.Stacked)
        // A stack is measured against its row totals, or the tallest column leaves the plot.
        assertTrue(stackedModel.max >= 8930.0, "stacked axis must clear the largest row total")
        val stacked = barRows(stackedModel, BarVariant.Stacked)
        stacked.forEach { row ->
            assertEquals(0f, row.segments.first().start)
            assertEquals(row.segments[0].size, row.segments[1].start, absoluteTolerance = 1e-6f)
            assertTrue(row.segments.last().let { it.start + it.size } <= 1f + 1e-6f)
        }
    }

    @Test fun horizontalRowsAlwaysLabelTheirBarsAndStackedOnesNever() {
        val chart = assertNotNull(model())
        assertTrue(showsValueLabels(chart, BarLayout(BarVariant.Grouped, horizontal = true, named = true)))
        assertFalse(showsValueLabels(chart, BarLayout(BarVariant.Stacked, horizontal = true, named = true)))
        // Three categories times two series is six bars, which still fit at 390dp.
        assertTrue(showsValueLabels(chart, BarLayout(BarVariant.Grouped, horizontal = false, named = true)))
        val wide = assertNotNull(
            readSeriesChart(
                rows("a" to List(6) { 1 }, "b" to List(6) { 2 }, labels = List(6) { "W3$it" }),
                "label", listOf("a", "b"), emptyList(),
            ),
        )
        assertFalse(showsValueLabels(wide, BarLayout(BarVariant.Grouped, horizontal = false, named = false)))
        assertTrue(showsValueAxis(wide, BarLayout(BarVariant.Grouped, horizontal = false, named = false)))
    }

    @Test fun oneUnnamedSeriesIsTheSingleSeriesChart() {
        val single = assertNotNull(
            readSeriesChart(rows("value" to listOf(4, 8, 6), labels = listOf("A", "B", "C")), "label", listOf("value"), emptyList()),
        )
        assertFalse(showsLegend(single, named = false), "an unnamed single series draws no legend")
        assertTrue(showsLegend(single, named = true))
        assertEquals(1, single.series.size)
        // Series one carries no dash: a single line is drawn solid.
        assertNull(SERIES_DASH[0])
        assertEquals(listOf(single.series[0]), endpointSeries(single))
    }

    @Test fun pastTwoSeriesOnlyTheLeadLineKeepsItsEndpoints() {
        val three = assertNotNull(
            readSeriesChart(
                rows("chat" to listOf(1, 2), "email" to listOf(3, 4), "phone" to listOf(5, 6), labels = listOf("W1", "W2")),
                "label", listOf("chat", "email", "phone"), listOf("Chat", "Email", "Phone"),
            ),
        )
        assertEquals(listOf("Chat"), endpointSeries(three).map { it.label })
        assertEquals(3, three.series.size)
        assertTrue(SERIES_DASH.take(3).drop(1).all { it != null }, "every extra line needs its own dash")
    }

    @Test fun legendAndTableCarryTheUnitOnTheNameInsteadOfOnTheNumber() {
        val chart = assertNotNull(model())
        val table = chartTable(chart, "sessions")
        assertEquals(listOf("", "This week (sessions)", "Last week (sessions)"), table.columns)
        assertEquals("4,820", table.rows[0].second[0])
    }

    @Test fun theTextAlternativeContainsEveryValue() {
        val chart = assertNotNull(model())
        val speech = chartTableSpeech(chart, "sessions", "Search and social both grew.")
        assertTrue(speech.startsWith("Search and social both grew."))
        listOf("4,820", "4,110", "3,960", "3,840", "2,570", "1,980").forEach {
            assertTrue(it in speech, "the spoken table must contain $it")
        }
        listOf("Paid search", "Organic", "Social", "This week (sessions)").forEach {
            assertTrue(it in speech, "the spoken table must contain $it")
        }
    }

    @Test fun everyRowSurvivesAtTheCatalogMaximum() {
        val eight = assertNotNull(
            readSeriesChart(rows("v" to List(8) { it + 1 }, labels = List(8) { "R$it" }), "label", listOf("v"), emptyList()),
        )
        assertEquals(8, eight.labels.size)
        assertEquals(8, barRows(eight, BarVariant.Grouped).size)
        val twelve = assertNotNull(
            readSeriesChart(rows("v" to List(12) { it + 1 }, labels = List(12) { "R$it" }), "label", listOf("v"), emptyList()),
        )
        assertEquals(12, lineChartModel(twelve).labels.size)
        // Five named fields would be a compile error upstream; the renderer still never draws more than four.
        val five = assertNotNull(
            readSeriesChart(
                rows("a" to listOf(1), "b" to listOf(2), "c" to listOf(3), "d" to listOf(4), "e" to listOf(5), labels = listOf("R")),
                "label", listOf("a", "b", "c", "d", "e"), emptyList(),
            ),
        )
        assertEquals(MAX_SERIES, five.series.size)
    }

    @Test fun withoutSeriesFieldsThereIsNoChartSoTheFallbackRuns() {
        // JSON object key order is not reliable across platforms and storage, so no renderer
        // works the series out from the rows (2026-09-24). Missing or empty is the same case.
        val rows = Json.parseToJsonElement("""[
            {"label": "Jan", "zeta": 1, "2025": 4, "alpha": 2},
            {"label": "Feb", "alpha": 1, "2024": 3, "zeta": 2}
        ]""").jsonArray.map { it.jsonObject }
        assertNull(readSeriesChart(rows, "label", emptyList(), emptyList()))
        assertNull(readSeriesChart(rows, "label", listOf(""), emptyList()))
        assertNull(readSeriesChart(campaign, "label", emptyList(), listOf("This week", "Last week")))
        // Named fields are drawn exactly in the order written, whatever order the rows use.
        assertEquals(listOf("alpha", "2024", "zeta"),
            assertNotNull(readSeriesChart(rows, "label", listOf("alpha", "2024", "zeta"), emptyList())).series.map { it.field })
    }

        @Test fun oneRowIsAWholeBarChart() {
        // S42's data shape allows a single row, so one bar in one category has to lay out
        // like any other bar chart.
        val chart = assertNotNull(
            readSeriesChart(rows("value" to listOf(20269), labels = listOf("Inference")), "label", listOf("value"), emptyList()),
        )
        assertEquals(listOf("Inference"), chart.labels)
        val bars = barRows(barChartModel(chart, BarVariant.Grouped), BarVariant.Grouped)
        assertEquals(1, bars.size)
        assertEquals(1, bars[0].segments.size)
        assertTrue(bars[0].segments[0].size > 0f)
        assertFalse(showsLegend(chart, named = false))
    }

    @Test fun emptyOrUnreadableDataFallsBackInsteadOfDrawingHalfAChart() {
        assertNull(readSeriesChart(emptyList(), "label", listOf("value"), emptyList()))
        val textOnly = listOf(buildJsonObject { put("label", "A"); put("value", "twelve") })
        assertNull(readSeriesChart(textOnly, "label", listOf("value"), emptyList()))
        assertNull(readSeriesChart(textOnly, "label", emptyList(), emptyList()))
    }

    @Test fun rowLabelsWrapOrTurnTheChartSidewaysInsteadOfBreakingAWord() {
        assertEquals(RowLabelLayout.Flat, rowLabelLayout(listOf("W33", "W34", "W35")))
        // Two centred lines, each still over the bars it names.
        assertEquals(RowLabelLayout.Wrapped, rowLabelLayout(listOf("Paid search", "Social ads", "Email", "Direct")))
        assertEquals(RowLabelLayout.Wrapped, rowLabelLayout(listOf("付费搜索渠道", "自然搜索渠道", "社交媒体渠道", "推荐渠道", "邮件渠道")))
        // One word wider than its own column can only be drawn sideways.
        assertEquals(RowLabelLayout.Horizontal, rowLabelLayout(listOf("Organic", "Referral", "Social", "Email")))
        assertEquals(RowLabelLayout.Horizontal, rowLabelLayout(listOf("Paid search", "Organic search", "Social", "Referral", "Email")))
    }

    @Test fun aWrappedLabelBreaksAtSpacesAndBetweenCjkCharactersOnly() {
        assertEquals(MAX_LABEL_LINES, 2)
        // Five categories in the narrowest card give each label a 54dp column.
        assertEquals(listOf("Paid", "search"), labelLines("Paid search", 54f))
        assertEquals(listOf("付费搜索", "渠道"), labelLines("付费搜索渠道", 54f))
        assertEquals(listOf("推荐渠道"), labelLines("推荐渠道", 54f))
        // A run wider than the column is never broken and never cut.
        assertNull(labelLines("Organic", 54f))
        assertNull(labelLines("International", 54f))
        assertEquals(listOf("Paid search"), labelLines("Paid search", 120f))
    }

    @Test fun barsKeepZeroOnTheAxisAndLinesFillTheirOwnRange() {
        val chart = assertNotNull(model())
        assertEquals(0.0, chart.min, "a bar length must stay proportional to its number")
        val line = lineChartModel(chart)
        assertTrue(line.min > 0.0, "a line is read for its shape, so it does not start at zero")
        assertTrue(line.min <= 1980.0 && line.max >= 4820.0)
        assertEquals(0f, axisFraction(chart, chart.min))
        assertEquals(1f, axisFraction(chart, chart.max))
    }

    @Test fun everySidewaysRowSharesOneTrackSoABarIsAsLongAsItsValue() {
        // Each row used to size its value column for its own number, so "83" left its row a
        // longer track than "84.1" did and the 83 bar was drawn longer than the 84.1 bar.
        val items = listOf("A" to 83.0, "B" to 84.1, "C" to -62.125, "D" to 7.0).map { (label, value) ->
            buildJsonObject { put("label", label); put("pct", value) }
        }
        val chart = assertNotNull(readSeriesChart(items, "label", listOf("pct"), emptyList()))
        val rows = barRows(chart, BarVariant.Grouped)
        // Printed widths far apart on purpose: "83" is half as wide as "84.1".
        val printed = rows.flatMap { row -> row.segments.map { it.text.length * 7f } }
        val columns = barColumns(390f, 120f, printed, 8f)
        assertEquals(printed.max(), columns.value, "the value column holds the widest number")
        assertEquals(390f, columns.label + columns.track + columns.value + 2 * 8f)
        // Every row draws its bar on that one track: the lane shares it out by the segment.
        val length = rows.associate { it.label to it.segments.single().size * columns.track }
        assertTrue(length.getValue("A") < length.getValue("B"), "83 must be shorter than 84.1")
        assertEquals(83 / 84.1, (length.getValue("A") / length.getValue("B")).toDouble(), 1e-5)
        assertEquals(62.125 / 84.1, (length.getValue("C") / length.getValue("B")).toDouble(), 1e-5)
        // One much wider number shortens every track by the same amount, so nothing reorders.
        val wider = barColumns(390f, 120f, printed + 200f, 8f)
        assertEquals(columns.track - (200f - printed.max()), wider.track, 0.001f)
        // The scale's unit sits in the same column, so the ticks end where the tracks end.
        assertEquals(390f - 120f - 56f - 16f, barColumns(390f, 120f, listOf(56f), 8f).track)
        // Nothing after the tracks: they run to the end of the row. A track never goes negative.
        assertEquals(390f - 120f - 8f, barColumns(390f, 120f, emptyList(), 8f).track)
        assertEquals(0f, barColumns(100f, 90f, listOf(40f), 8f).track)
    }

    @Test fun pastEightCategoriesABarChartTurnsSidewaysWhateverItsLabelsSay() {
        // "W1".."W16" fit their own column, but that column is 17dp wide and four grouped
        // bars inside it are 4dp each. Eight is today's limit, so nothing drawn changes.
        assertEquals(MAX_UPRIGHT_CATEGORIES, 8)
        assertEquals(RowLabelLayout.Flat, rowLabelLayout(List(8) { "W${it + 1}" }))
        assertEquals(RowLabelLayout.Horizontal, rowLabelLayout(List(16) { "W${it + 1}" }))
        assertEquals(RowLabelLayout.Horizontal, rowLabelLayout(List(9) { "${it + 1}" }))
    }

    @Test fun theSidewaysLabelColumnFollowsTheTextSoNoNameIsBrokenInsideAWord() {
        // A weighted column drew "MARKETPLAC" over "E" once a report bound nine channels.
        // The Web takes this column from `max-content` and SwiftUI from a Grid column;
        // Compose has to work the width out, and then wrap only at the breaks it allows.
        val channels = listOf("Paid search", "Organic", "Social ads", "Marketplace")
        val cap = 390f * 0.42f
        val column = rowLabelColumnWidth(channels, cap)
        assertTrue(column >= labelWidthOf("MARKETPLACE"), "the longest name has to fit")
        assertEquals(listOf("Marketplace"), labelLines("Marketplace", column))
        // A cap too tight for the whole phrase still leaves room for its longest word, so
        // the label wraps at the space instead of inside "SEARCH".
        val tight = rowLabelColumnWidth(listOf("Paid search advertising", "Organic"), 70f)
        assertEquals(listOf("Paid search", "advertising"), labelLines("Paid search advertising", tight))
        assertEquals(0f, rowLabelColumnWidth(emptyList(), cap))
    }

    private fun labelWidthOf(label: String) = label.length * 8f + 6f

    @Test fun aMonthOfDailyPointsKeepsOnlyItsEndMarkers() {
        // 31 markers across 275dp are 9dp apart and 5.5dp wide: a chain of beads over the
        // line. The data keeps every point; only the marker layer thins out.
        fun daily(count: Int) = assertNotNull(
            readSeriesChart(
                List(count) { index ->
                    buildJsonObject {
                        put("day", "09-${(index + 1).toString().padStart(2, '0')}")
                        put("spend", 1000 + index * 7)
                    }
                },
                labelField = "day",
                seriesFields = listOf("spend"),
                seriesLabels = emptyList(),
            )
        )
        assertTrue(showsPointMarkers(daily(12)), "a chart inside the old limit is unchanged")
        assertTrue(showsPointMarkers(daily(18)))
        assertFalse(showsPointMarkers(daily(19)))
        assertFalse(showsPointMarkers(daily(31)))
        assertEquals(31, chartTable(daily(31), "USD").rows.size)
    }

    /* ------------------- areas, slices, rings, radar and scatter (S44-S46, S16, S17) */

    private val plot = PlotRect(18f, 18f, 284f, 84f)

    private val backlog = rows(
        "low" to listOf(26, 28, 31),
        "medium" to listOf(12, 14, 13),
        "high" to listOf(4, 5, 4),
        labels = listOf("09-14", "09-15", "09-16"),
    )

    private fun backlogModel(items: List<JsonObject> = backlog) =
        assertNotNull(readSeriesChart(items, "label", listOf("low", "medium", "high"), emptyList()))

    @Test fun aStackedAreaIsMeasuredAgainstRowTotalsAndSitsFlatOnTheBaseline() {
        val base = backlogModel()
        val stacked = areaChartModel(base, AreaVariant.Stacked)
        assertTrue(stacked.max >= 42.0, "the stacked axis must clear the largest row total")
        // An overlay shares the plain axis, so two bands can be compared directly.
        assertEquals(base.max, areaChartModel(base, AreaVariant.Overlay).max)

        val bands = areaBands(stacked, AreaVariant.Stacked, plot)
        assertEquals(3, bands.size)
        val baseline = plot.y + plot.height
        // The first band closes on the baseline; the ones above close on the band below.
        assertEquals(baseline, bands[0].runs[0].floor[0].y, absoluteTolerance = 1e-3f)
        assertTrue(bands[1].points.indices.all { bands[1].points[it].y < bands[0].points[it].y })
        bands.forEach { band ->
            assertEquals(1, band.runs.size)
            assertEquals(3, band.points.size)
            // The fill closes on the floor of the same run, so the shape never floats.
            assertEquals(band.runs[0].top.size, band.runs[0].floor.size)
        }
    }

    @Test fun anAreaBreaksAtARowWithNoNumberInsteadOfDroppingToZero() {
        val gapped = rows(
            "low" to listOf(26, 28, 31, null, 34, 33),
            "medium" to listOf(12, 14, 13, 15, 17, 16),
            "high" to listOf(4, 5, 4, 6, 5, 4),
            labels = listOf("09-14", "09-15", "09-16", "09-17", "09-18", "09-19"),
        )
        val low = areaBands(backlogModel(gapped), AreaVariant.Overlay, plot)[0]
        // Two shapes with a hole between them: the gap is a gap, not a dip to the baseline.
        assertEquals(2, low.runs.size)
        assertEquals(5, low.points.size)
        // A run of one point is no shape at all, so it is not filled either.
        val lone = rows(
            "low" to listOf(26, null, 31),
            "medium" to listOf(12, 14, 13),
            "high" to listOf(4, 5, 4),
            labels = listOf("09-14", "09-15", "09-16"),
        )
        assertEquals(emptyList(), areaBands(backlogModel(lone), AreaVariant.Overlay, plot)[0].runs)
    }

    private val refunds = rows(
        "requests" to listOf(186, 142, 97),
        labels = listOf("Arrived damaged", "Wrong size", "Late delivery"),
    )

    @Test fun slicesKeepTheOrderTheyArrivedInAndCarryTheirOwnBoundValue() {
        val model = assertNotNull(readSeriesChart(refunds, "label", listOf("requests"), emptyList()))
        val slices = pieSlices(model, donut = true)
        assertEquals(listOf("Arrived damaged", "Wrong size", "Late delivery"), slices.map { it.label })
        assertEquals(listOf(186.0, 142.0, 97.0), slices.map { it.value })
        assertEquals(listOf("186", "142", "97"), slices.map { it.text })
        // Every slice starts where the one before it ended, and they close the circle exactly.
        assertEquals(0f, slices.first().startAngle)
        slices.zipWithNext().forEach { (before, after) ->
            assertEquals(before.startAngle + before.sweepAngle, after.startAngle, absoluteTolerance = 1e-3f)
        }
        assertEquals(360f, slices.last().let { it.startAngle + it.sweepAngle }, absoluteTolerance = 1e-3f)
        // A donut cuts a hole; a pie closes on the centre. 0.618 is the ratio Swift Charts uses
        // in its own donut example, so the number is written out rather than read back.
        assertEquals(0.618f, DONUT_HOLE)
        assertEquals(slices[0].outerRadius * 0.618f, slices[0].innerRadius, absoluteTolerance = 1e-3f)
        assertEquals(42f, slices[0].outerRadius, absoluteTolerance = 1e-3f)
        assertEquals(0f, pieSlices(model, donut = false)[0].innerRadius)
    }

    @Test fun oneSliceCoveringTheWholeCircleStillDraws() {
        val model = assertNotNull(
            readSeriesChart(
                rows("value" to listOf(12, 0), labels = listOf("All of it", "None")),
                "label", listOf("value"), emptyList(),
            ),
        )
        val whole = pieSlices(model, donut = true).first()
        // The Web halves this arc because one SVG arc command whose ends round together draws
        // nothing; a Canvas arc has no such degeneracy, so the full sweep is drawn as it stands.
        assertEquals(360f, whole.sweepAngle, absoluteTolerance = 1e-3f)
    }

    @Test fun aPieOfNothingDrawsNothingSoTheCatalogFallbackRuns() {
        val zeros = assertNotNull(
            readSeriesChart(rows("value" to listOf(0, 0), labels = listOf("a", "b")), "label", listOf("value"), emptyList()),
        )
        assertEquals(emptyList(), pieSlices(zeros, donut = true))
        assertEquals(emptyList(), radialTracks(zeros))
    }

    @Test fun orderedShapesReuseTheFourSeriesColoursAtALowerOpacityPastTheFourth() {
        assertEquals(OrderedTone(1, false), orderedTone(0))
        assertEquals(OrderedTone(4, false), orderedTone(3))
        assertEquals(OrderedTone(1, true), orderedTone(4))
        assertEquals(OrderedTone(2, true), orderedTone(5))
    }

    @Test fun radialTracksRunOutsideInScaledAgainstTheLargestValueInTheSet() {
        val model = assertNotNull(
            readSeriesChart(
                rows("used" to listOf(812, 540, 233), labels = listOf("API", "Storage", "Seats")),
                "label", listOf("used"), emptyList(),
            ),
        )
        val tracks = radialTracks(model)
        assertEquals(listOf(812.0, 540.0, 233.0), tracks.map { it.value })
        assertEquals(listOf(44f, 32f, 20f), tracks.map { it.radius })
        // The largest value is a full turn, stopping a thousandth short so both ends exist.
        assertEquals(359.999f, tracks[0].sweep)
        assertTrue(tracks[1].sweep < tracks[0].sweep)

        // A fourth track has to fit inside the third without swallowing its own groove.
        val four = radialTracks(
            assertNotNull(
                readSeriesChart(
                    rows("used" to List(4) { 10 * (it + 1) }, labels = List(4) { "Q$it" }),
                    "label", listOf("used"), emptyList(),
                ),
            ),
        )
        assertEquals(listOf(44f, 34f, 24f, 14f), four.map { it.radius })
    }

    private val radarCentre = PlotPoint(50f, 50f)

    @Test fun radarVerticesStartAtTwelveOClockAndStayInsideTheOuterRing() {
        val points = radarPoints(listOf(1.0, 0.5, 0.0, null, 2.0), 38f, radarCentre)
        assertEquals(5, points.size)
        // The first vertex is straight up at full score; a null reads as the centre.
        assertEquals(50f, points[0].x, absoluteTolerance = 1e-3f)
        assertEquals(12f, points[0].y, absoluteTolerance = 1e-3f)
        assertEquals(PlotPoint(50f, 50f), points[3])
        // A score above one is clamped to the outer ring instead of leaving the box.
        assertEquals(38f, kotlin.math.hypot(points[4].x - 50f, points[4].y - 50f), absoluteTolerance = 1e-3f)
    }

    private val vendorAxes = listOf("Uptime", "Support", "Pricing", "Security", "Roadmap")
    private val limitAxes = listOf("Price", "Support", "Security", "Roadmap", "Onboarding", "Integrations")

    @Test fun radarNameSitsOutsideItsOwnVertexAnchoredByTheSideItIsOn() {
        val layout = radarLayout(vendorAxes)
        assertFalse(layout.row)
        // Five short names fit at the radius S16 already drew at, so nothing shrank.
        assertEquals(68f, layout.radius)
        assertEquals(
            listOf(
                RadarAnchor.Middle to RadarRise.Above,
                RadarAnchor.Start to RadarRise.Above,
                RadarAnchor.Start to RadarRise.Below,
                RadarAnchor.End to RadarRise.Below,
                RadarAnchor.End to RadarRise.Above,
            ),
            layout.labels.map { it.anchor to it.rise },
        )
        assertEquals(vendorAxes, layout.labels.map { it.lines.joinToString(" ") })
        // Clockwise from twelve: the right-hand names start right of the centre line and the
        // left-hand ones end left of it.
        assertTrue(layout.labels[1].x > layout.centre.x && layout.labels[2].x > layout.centre.x)
        assertTrue(layout.labels[3].x < layout.centre.x && layout.labels[4].x < layout.centre.x)
        assertEquals(layout.centre.x, layout.labels[0].x)
        // Nothing hangs outside the box, on either edge or either end.
        layout.labels.forEach { label ->
            val width = label.lines.maxOf { line -> 6f + line.length * 8f }
            val left = when (label.anchor) {
                RadarAnchor.Start -> label.x
                RadarAnchor.End -> label.x - width
                RadarAnchor.Middle -> label.x - width / 2
            }
            assertTrue(left >= 0f, label.lines.first())
            assertTrue(left + width <= layout.width, label.lines.first())
            assertTrue(label.top >= 0f && label.top + label.lines.size * RADAR_LABEL_LINE <= layout.height)
        }
    }

    @Test fun sixAxesGetTheSixthAnchorPairAndThePolygonShrinksToMakeRoom() {
        val layout = radarLayout(limitAxes)
        assertFalse(layout.row)
        assertEquals(
            listOf(
                RadarAnchor.Middle to RadarRise.Above,
                RadarAnchor.Start to RadarRise.Above,
                RadarAnchor.Start to RadarRise.Below,
                RadarAnchor.Middle to RadarRise.Below,
                RadarAnchor.End to RadarRise.Below,
                RadarAnchor.End to RadarRise.Above,
            ),
            layout.labels.map { it.anchor to it.rise },
        )
        // "Integrations" is one unbreakable word wider than the column the natural radius leaves
        // it, so the radius steps down until the word fits whole.
        assertEquals(48f, layout.radius)
        assertEquals(List(6) { 1 }, layout.labels.map { it.lines.size })
        // The box is trimmed to the names it actually holds, and the polygon stays inside it.
        assertEquals(0f, layout.labels.minOf { it.top })
        assertEquals(layout.height, layout.labels.maxOf { it.top + it.lines.size * RADAR_LABEL_LINE })
        assertTrue(layout.centre.y - layout.radius >= 0f)
        assertTrue(layout.centre.y + layout.radius <= layout.height)
        // One character wider and even the smallest polygon cannot leave room for that one word.
        val wider = radarLayout(limitAxes.map { if (it == "Integrations") "Integrationss" else it })
        assertTrue(wider.row)
        assertEquals(emptyList(), wider.labels)
    }

    @Test fun cjkAxisNameWrapsBetweenCharactersInsteadOfTurningTheChartIntoARow() {
        val layout = radarLayout(listOf("价格", "支持", "安全", "路线图", "上手难度", "集成能力"))
        assertFalse(layout.row)
        assertEquals(68f, layout.radius)
        assertEquals(List(6) { 1 }, layout.labels.map { it.lines.size })
        // A long Chinese name has no spaces, so it may only break between characters.
        val long = radarLayout(listOf("客户端访问稳定性", "支持", "安全", "路线图", "上手难度", "集成"))
        assertFalse(long.row)
        assertEquals(listOf("客户端访问稳定性"), long.labels[0].lines)
        // Two Latin words wrap onto the second line the same rule gives the bar chart.
        val wrapped = radarLayout(
            listOf("Time to value", "Support quality", "Data residency", "Roadmap fit", "Onboarding effort", "Cost per seat"),
        )
        assertEquals(listOf("Support", "quality"), wrapped.labels[1].lines)
        assertTrue(wrapped.labels.all { it.lines.size <= MAX_LABEL_LINES })
    }

    @Test fun namesThatCannotBePlacedAllFallBackToTheRowTogether() {
        val layout = radarLayout(
            listOf(
                "Implementation effort",
                "Security certifications",
                "Documentation coverage",
                "Partner ecosystem",
                "Total cost of ownership",
            ),
        )
        assertTrue(layout.row)
        assertEquals(emptyList(), layout.labels)
        // The drawing keeps its full size, and the box keeps only the drawing.
        assertEquals(RADAR_RADIUS, layout.radius)
        assertEquals(2 * (68f + 8f), layout.height)
        // One unplaceable name is enough: the other four would have fitted alone.
        val mixed = radarLayout(vendorAxes.take(4) + "Documentation coverage")
        assertTrue(mixed.row)
        assertEquals(emptyList(), mixed.labels)
    }

    @Test fun radarValueColumnHoldsItsOwnHeadSoASeriesNameIsNeverBroken() {
        val scores = rows(
            "acme" to listOf(82, 61, 93),
            "northwind" to listOf(54, 88, 72),
            labels = listOf("Price", "Support", "Security"),
        )
        val two = readSeriesChart(scores, "label", listOf("acme", "northwind"), listOf("Acme", "Northwind"))!!
        // "Northwind" is nine characters; a 38dp column broke it into "North" and "wind".
        assertEquals(6f + 9 * 8f, radarValueColumn(two))
        // One series has no head at all, so the column only has to hold a 0-1 score.
        val one = readSeriesChart(scores, "label", listOf("acme"), listOf("Acme"))!!
        assertEquals(38f, radarValueColumn(one))
        // Past the cap the head wraps rather than eating the axis names' half of the row.
        val wide = readSeriesChart(scores, "label", listOf("acme", "northwind"),
                                   listOf("Acme Corporation International", "Northwind"))!!
        assertEquals(96f, radarValueColumn(wide))
    }

    @Test fun radarGridIsDrawnFromTheSameGeometryAsTheFaces() {
        val layout = radarLayout(limitAxes)
        val grid = radarGrid(6, layout.radius, layout.centre)
        // Two rings, at half and at the top of the declared 0-1 range.
        assertEquals(2, grid.rings.size)
        assertEquals(6, grid.spokes.size)
        // The outer ring runs through the vertices the spokes end at, and the inner one is exactly
        // half the way out, so a reader can place a value on an axis.
        grid.spokes.forEachIndexed { index, spoke ->
            assertEquals(spoke.x, grid.rings[1][index].x, absoluteTolerance = 1e-3f)
            assertEquals(spoke.y, grid.rings[1][index].y, absoluteTolerance = 1e-3f)
            assertEquals((layout.centre.x + spoke.x) / 2, grid.rings[0][index].x, absoluteTolerance = 1e-3f)
        }
        // A face of all ones lands on the outer ring.
        assertEquals(grid.spokes, radarPoints(List(6) { 1.0 }, layout.radius, layout.centre))
    }

    private val requests = rows(
        "effort" to listOf(2, 5, 1),
        "impact" to listOf(8, 9, 4),
        "accounts" to listOf(14, 22, 9),
        labels = listOf("Bulk export", "SSO", "Dark mode"),
    )

    private val scatterPlot = PlotRect(6f, 6f, 88f, 88f)

    @Test fun aScatterReadsXAndYAndAnOptionalWeightEachAxisScaledOnItsOwn() {
        val model = assertNotNull(
            readSeriesChart(requests, "label", listOf("effort", "impact", "accounts"), listOf("Effort", "Impact", "Accounts")),
        )
        val points = scatterPoints(model, scatterPlot)
        assertEquals(3, points.size)
        // The cloud fills the plot: the extremes land on its edges, not in one corner.
        assertEquals(listOf(6f, 94f), listOf(points.minOf { it.x }, points.maxOf { it.x }))
        assertEquals(listOf(6f, 94f), listOf(points.minOf { it.y }, points.maxOf { it.y }))
        // The weight is a size, and the heaviest point is the largest marker.
        assertTrue(points[1].radius > points[2].radius)

        // Without a third field every marker is the same size.
        val plain = scatterPoints(
            assertNotNull(readSeriesChart(requests, "label", listOf("effort", "impact"), emptyList())),
            scatterPlot,
        )
        assertEquals(1, plain.map { it.radius }.toSet().size)
        // Two fields are the minimum; one is not a plot.
        assertEquals(
            emptyList(),
            scatterPoints(assertNotNull(readSeriesChart(requests, "label", listOf("effort"), emptyList())), scatterPlot),
        )
    }

    @Test fun aScatterDropsARowMissingEitherCoordinateRatherThanGuessingAZero() {
        val withGap = requests + rows("effort" to listOf(8), labels = listOf("Audit log"))
        val model = assertNotNull(readSeriesChart(withGap, "label", listOf("effort", "impact"), emptyList()))
        assertEquals(4, model.labels.size)
        assertEquals(3, scatterPoints(model, scatterPlot).size)
        // The table still carries the row, with the missing value marked.
        assertEquals(listOf("8", "—"), chartTable(model, null).rows[3].second)
    }

    @Test fun aPointNameStaysInsideThePlotFlippingSidesAndIsDroppedRatherThanClipped() {
        val box = PlotSize(270f, 176f)
        val model = assertNotNull(readSeriesChart(requests, "label", listOf("effort", "impact"), emptyList()))
        val points = scatterPoints(model, scatterPlot)
        val names = scatterLabels(points, box)
        assertEquals(3, names.size)

        // Every placed name sits fully inside the box.
        names.forEach { name ->
            val point = assertNotNull(points.firstOrNull { it.index == name.index })
            val width = name.label.length * 8f + 6f
            val x = point.x / 100f * box.width
            val left = when (name.align) {
                ScatterAlign.Center -> x - width / 2
                ScatterAlign.Start -> x
                ScatterAlign.End -> x - width
            }
            val y = point.y / 100f * box.height
            val top = if (name.below) y + name.gap else y - name.gap - 14f
            assertTrue(left >= 0f && left + width <= box.width, "${name.label} must stay inside sideways")
            assertTrue(top >= 0f && top + 14f <= box.height, "${name.label} must stay inside vertically")
        }
        // The highest point has no room above it, so its name flips below.
        val highest = points.minBy { it.y }
        assertTrue(assertNotNull(names.firstOrNull { it.index == highest.index }).below)
        // A point against the left edge anchors its name to the point instead of centring.
        val leftmost = points.minBy { it.x }
        assertEquals(ScatterAlign.Start, assertNotNull(names.firstOrNull { it.index == leftmost.index }).align)

        // Two points on top of each other: the second name has nowhere to go, so it is dropped
        // from the plot rather than clipped or overlapped. The table still names every point.
        val crowdedModel = assertNotNull(
            readSeriesChart(
                listOf(
                    buildJsonObject { put("label", "Alpha service"); put("a", 1.0); put("b", 1.0) },
                    buildJsonObject { put("label", "Beta service"); put("a", 1.001); put("b", 1.001) },
                    buildJsonObject { put("label", "Gamma service"); put("a", 2.0); put("b", 2.0) },
                ),
                "label", listOf("a", "b"), emptyList(),
            ),
        )
        val crowded = scatterLabels(scatterPoints(crowdedModel, scatterPlot), box)
        assertTrue(crowded.size < 3, "a name that cannot be placed is dropped")
        assertEquals(3, chartTable(crowdedModel, null).rows.size)
    }

    @Test fun pointNamesAreDrawnUpToEightPoints() {
        assertEquals(8, SCATTER_LABEL_LIMIT)
        assertEquals(PlotSize(270f, 176f), SCATTER_LABEL_BOX)
    }

    @Test fun chartValuesPrintTheWayAReportWritesNumbers() {
        // Same cases as Web's formatChartNumber test.
        assertEquals("2,320", formatValue(2320.0))
        assertEquals("300", formatValue(300.0))
        assertEquals("0", formatValue(0.0))
        assertEquals("0", formatValue(-0.0))
        assertEquals("1,234,567", formatValue(1234567.0))
        // A true minus sign (U+2212), the character the report's tables use, not a hyphen.
        assertEquals("\u2212620", formatValue(-620.0))
        assertEquals("\u22121,500", formatValue(-1500.0))
        // Nothing is rounded.
        assertEquals("1,234.5678", formatValue(1234.5678))
        assertEquals("\u22120.5", formatValue(-0.5))
        // A value keeps every digit the author wrote; only the grouping and the sign change.
        assertEquals("1,234.50", displayNumber("1234.50"))
        assertEquals("\u22121e-7", displayNumber("-1e-7"))
    }

    @Test fun aGroupedBarChartPrintsFormattedLabelsTicksAndSpokenValues() {
        val rows = Json.parseToJsonElement("""[
            {"label": "Organic", "previous": 2100, "current": 2320},
            {"label": "Paid ads", "previous": 300, "current": -620},
            {"label": "Affiliate", "previous": 600, "current": 700}
        ]""").jsonArray.map { it.jsonObject }
        val chart = assertNotNull(readSeriesChart(rows, "label", listOf("previous", "current"), listOf("23 Sep", "24 Sep")))
        val plot = barChartModel(chart, BarVariant.Grouped)
        assertEquals(listOf("2,100", "2,320", "300", "\u2212620", "600", "700"), barRows(plot, BarVariant.Grouped).flatMap { row -> row.segments.map { it.text } })
        assertEquals(listOf("300", "\u2212620"), chartTable(chart, "SGD").rows[1].second)
        assertTrue("\u2212620" in chartTableSpeech(chart, "SGD", null))
        val ticks = plot.ticks.map(::formatValue)
        assertTrue(ticks.any { it.startsWith("\u2212") } && ticks.none { "-" in it }, "negative ticks use the same minus: $ticks")
        // A category that is a number is a name, not a value, and is not grouped.
        val years = listOf(buildJsonObject { put("label", 2024); put("v", 1) })
        assertEquals(listOf("2024"), assertNotNull(readSeriesChart(years, "label", listOf("v"), emptyList())).labels)
    }

    @Test fun singleSeriesChartsPrintNumbersGroupedAndTextAsSent() {
        val item = buildJsonObject { put("value", -1500); put("text", "12%"); put("flag", true) }
        assertEquals("\u22121,500", item.chartValueText())
        assertEquals("12%", item.chartValueText("text"))
        assertEquals("true", item.chartValueText("flag"))
        assertNull(item.chartValueText("missing"))
    }

    @Test fun tickLabelsPrintLikeTheBoundNumbers() {
        assertEquals("4,820", formatValue(4820.0))
        assertEquals("1.5", formatValue(1.5))
        val chart = assertNotNull(model())
        assertTrue(chart.ticks.all { formatValue(it) !in setOf("", "NaN") })
        assertTrue(edgeTicks(chart).size <= 3)
    }
}
