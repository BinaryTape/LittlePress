import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

final class StaticControlValuesTests: XCTestCase {
    func testPreservesEveryOptionAndTypedSelections() {
        XCTAssertEqual(staticStringValue(["value": 42]), "42")
        XCTAssertEqual(staticStringValue(["value": true]), "")
        let props: [String: Any] = [
            "value": ["long", "compact"],
            "options": [
                ["value": "long", "label": "A long option that must wrap", "disabled": true],
                ["value": "compact", "label": "Compact"],
            ],
        ]
        XCTAssertEqual(staticStringValues(props), ["long", "compact"])
        XCTAssertEqual(staticControlOptions(props), [
            StaticControlOption(value: "long", label: "A long option that must wrap", disabled: true),
            StaticControlOption(value: "compact", label: "Compact", disabled: false),
        ])
    }

    // The same table is asserted in
    // ui-foundation/surface/typescript/packages/renderer-web/test/control-state.test.mjs and
    // ui-foundation/android/sdk-renderer-compose/src/commonTest/.../StaticA2uiSurfaceTest.kt.
    // A renderer that greys the control out on an invalid form fails here first.
    func testFormSubmitStaysPressableUntilTheHostDisablesIt() {
        XCTAssertTrue(staticFormSubmitIsEnabled(interactive: true, disabled: false, hasSubmitAction: true))
        XCTAssertFalse(staticFormSubmitIsEnabled(interactive: true, disabled: true, hasSubmitAction: true))
        XCTAssertFalse(staticFormSubmitIsEnabled(interactive: true, disabled: false, hasSubmitAction: false))
        XCTAssertFalse(staticFormSubmitIsEnabled(interactive: false, disabled: false, hasSubmitAction: true))
    }

    func testTheSliderWritesExactDecimalStops() {
        XCTAssertEqual(staticSliderStepValue(120.00000762939453, minimum: 0, maximum: 200, step: 10), 120)
        XCTAssertEqual(staticSliderStepValue(0.30000000000000004, minimum: 0, maximum: 1, step: 0.1), 0.3)
        XCTAssertEqual(staticSliderStepValue(-0.14999999999999997, minimum: -0.45, maximum: 0.55, step: 0.1), -0.15)
        XCTAssertEqual(staticSliderStepValue(1.08, minimum: 0, maximum: 1.08, step: 0.1), 1)
        XCTAssertEqual(staticSliderStepValue(3.0000000000000004e-7, minimum: 0, maximum: 1e-6, step: 1e-7), 3e-7)
    }

    func testTabsUseTheNeutralWebMetrics() {
        XCTAssertEqual([StaticTabMetrics.height, StaticTabMetrics.minWidth, StaticTabMetrics.horizontalPadding, StaticTabMetrics.gap],
                       [48, 44, 2, 24])
        XCTAssertEqual([StaticTabMetrics.panelGap, StaticTabMetrics.indicator, StaticTabMetrics.divider, StaticTabMetrics.labelSize],
                       [16, 2, 1, 14])
    }

    func testTabsKeepLabelsAndChooseABoundedFallbackPanel() {
        let props: [String: Any] = ["initialIndex": 99, "labels": ["Overview", "A very long details label"]]
        XCTAssertEqual(staticTabLabels(props), ["Overview", "A very long details label"])
        XCTAssertEqual(staticInitialTabIndex(props, childCount: 2), 0)
        XCTAssertEqual(staticInitialTabIndex(props, childCount: 0), 0)
    }


    func testGeneratedRegistryRecognizesAllSixControlComponents() {
        let controls: Set<String> = ["lp.select", "lp.checkbox", "lp.choice-group", "lp.slider", "lp.form", "lp.tabs", "lp.popover"]
        XCTAssertEqual(foundationStaticComponents.count, 43)
        XCTAssertTrue(controls.isSubset(of: foundationStaticComponents))
    }

    func testPopoverAndSegmentedVariantsKeepExpectedChildrenAndIndices() {
        let popover = StaticNode(
            id: "pop",
            component: "LPPopover_Default",
            props: [
                "placement": "bottom",
                "label": "Fee breakdown",
                "closeLabel": "Dismiss",
                "triggerVariant": "outline",
            ],
            children: [
                StaticNode(id: "trig", component: "LPRichText_Default", props: [:], children: []),
                StaticNode(id: "body", component: "LPRichText_Default", props: [:], children: []),
            ]
        )
        XCTAssertTrue(foundationStaticComponents.contains("lp.popover"))
        XCTAssertEqual(popover.children.count, 2)

        let segmentedTabs: [String: Any] = [
            "variant": "segmented",
            "initialIndex": 1,
            "labels": ["Monthly", "Yearly"],
        ]
        XCTAssertEqual(staticTabLabels(segmentedTabs), ["Monthly", "Yearly"])
        XCTAssertEqual(staticInitialTabIndex(segmentedTabs, childCount: 2), 1)

        let dangerLg = staticPopoverTriggerMetrics(variant: nil, intent: "danger", size: "lg")
        XCTAssertEqual(dangerLg.intent, "danger")
        XCTAssertEqual(dangerLg.variant, "outline")
        XCTAssertEqual(dangerLg.minHeight, 48)
        XCTAssertEqual(dangerLg.horizontalPadding, 20)
        XCTAssertEqual(dangerLg.fontSize, 15)

        let accentSm = staticPopoverTriggerMetrics(variant: nil, intent: "accent", size: "sm")
        XCTAssertEqual(accentSm.variant, "solid")
        XCTAssertEqual(accentSm.intent, "accent")
        XCTAssertEqual(accentSm.minHeight, 36)
        XCTAssertEqual(accentSm.fontSize, 13)
    }

    // The same classification is asserted in
    // ui-foundation/android/sdk-renderer-compose/src/commonTest/.../StaticA2uiSurfaceTest.kt and
    // ui-foundation/surface/typescript/packages/renderer-web/test/control-state.test.mjs.
    func testTheKeyboardFollowsWhatTheFieldAcceptsBeforeItsInputType() {
        XCTAssertEqual(staticInputEntry(inputType: "text", validation: "phone-sg"), .phone)
        XCTAssertEqual(staticInputEntry(inputType: "tel", validation: "none"), .phone)
        XCTAssertEqual(staticInputEntry(inputType: "text", validation: "email"), .email)
        XCTAssertEqual(staticInputEntry(inputType: "url", validation: nil), .url)
        XCTAssertEqual(staticInputEntry(inputType: "text", validation: "number"), .number)
        XCTAssertEqual(staticInputEntry(inputType: "text", validation: "iso-date"), .date)
        XCTAssertEqual(staticInputEntry(inputType: "time", validation: "none"), .time)
        XCTAssertEqual(staticInputEntry(inputType: "datetime-local", validation: "host"), .dateTime)
        XCTAssertEqual(staticInputEntry(inputType: "textarea", validation: "email"), .multiline)
        XCTAssertEqual(staticInputEntry(inputType: nil, validation: nil), .text)
        // A password is a secret whatever it is checked as.
        XCTAssertEqual(staticInputEntry(inputType: "password", validation: "email"), .password)
        XCTAssertEqual(staticInputEntry(inputType: "password", validation: "none"), .password)
        XCTAssertEqual(staticInputTraits(["inputType": "password", "validation": "none"]),
                       StaticInputTraits(keyboard: .standard, content: nil, autocorrect: false, capitalization: .never))

        XCTAssertEqual(staticInputTraits(["inputType": "email", "validation": "email"]),
                       StaticInputTraits(keyboard: .emailAddress, content: .emailAddress, autocorrect: false, capitalization: .never))
        XCTAssertEqual(staticInputTraits(.url),
                       StaticInputTraits(keyboard: .url, content: .url, autocorrect: false, capitalization: .never))
        XCTAssertEqual(staticInputTraits(["inputType": "tel", "validation": "phone-sg"]),
                       StaticInputTraits(keyboard: .numbersAndPunctuation, content: .telephoneNumber, autocorrect: false, capitalization: .never))
        for entry: StaticInputEntry in [.number, .date, .time] {
            XCTAssertEqual(staticInputTraits(entry).keyboard, .numbersAndPunctuation)
            XCTAssertFalse(staticInputTraits(entry).autocorrect)
        }
        XCTAssertEqual(staticInputTraits(.dateTime).capitalization, .characters)
        XCTAssertEqual(staticInputTraits(.text),
                       StaticInputTraits(keyboard: .standard, content: nil, autocorrect: true, capitalization: .sentences))
    }

    func testAPasswordToggleSaysWhatATapDoesAndNeverTheValue() {
        XCTAssertEqual(staticPasswordToggleLabel(shown: false, locale: nil), "Show password")
        XCTAssertEqual(staticPasswordToggleLabel(shown: true, locale: "en-US"), "Hide password")
        XCTAssertEqual(staticPasswordToggleLabel(shown: false, locale: "zh-CN"), "显示密码")
        XCTAssertEqual(staticPasswordToggleLabel(shown: true, locale: "zh-Hans"), "隐藏密码")
        XCTAssertEqual(staticFieldAccessibilityValue("", password: true), "Empty")
        XCTAssertEqual(staticFieldAccessibilityValue("s3cret", password: true), "Filled")
        XCTAssertEqual(staticFieldAccessibilityValue("Mina", password: false), "Mina")
    }

    func testAControlIsNamedByItsLabelAndSaysRequiredInsteadOfTheStar() {
        XCTAssertEqual(staticFieldAccessibleName("Display name", required: false), "Display name")
        XCTAssertEqual(staticFieldAccessibleName("Display name", required: true), "Display name, required")
        XCTAssertEqual(staticFieldAccessibleName(" ", required: false), "Field")
    }

    func testTheRequiredStarCannotWrapAwayFromTheLabel() {
        // A plain space is a line-break opportunity; U+00A0 is not.
        XCTAssertEqual(staticRequiredMarkSeparator.unicodeScalars.map(\.value), [0x00A0])
    }

    func testReturnMovesToTheNextEnabledTextFieldInTheSamePanel() {
        func node(_ id: String, _ component: String, _ props: [String: Any] = [:], _ children: [StaticNode] = []) -> StaticNode {
            StaticNode(id: id, component: component, props: props, children: children)
        }
        let form = node("form", "LPForm_Default", [:], [
            node("name", "LPInputField_Default"),
            node("tabs", "LPTabs_Default", [:], [
                node("session", "LPStack_Default", [:], [
                    node("note", "LPInputField_Default", ["inputType": "textarea"]),
                    node("date", "LPInputField_Default", ["inputType": "date"]),
                    node("locked", "LPInputField_Default", ["disabled": true]),
                    node("language", "LPSelect_Default"),
                    node("time", "LPInputField_Default", ["inputType": "time"]),
                ]),
                node("contact", "LPStack_Default", [:], [node("email", "LPInputField_Default")]),
            ]),
            node("city", "LPInputField_Default"),
        ])
        XCTAssertEqual(staticTextFieldSuccessors(form), [
            // Outside the tabs, Return skips the panels instead of opening one.
            "name": "city",
            // Within a panel it passes disabled fields and non-text controls.
            "note": "date",
            "date": "time",
        ])
    }
}
