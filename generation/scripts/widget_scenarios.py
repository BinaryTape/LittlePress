"""The cross-domain Widget scenarios: inputs for `run-widget-benchmark.py` and for tests.

Kept beside the benchmark scripts, outside the installed package: no generation code reads it.
"""

from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
from typing import Any

from littlepress_generation.widget.models import (
    WidgetActionCapability,
    WidgetActionPayloadBinding,
    WidgetScenarioEntry,
    WidgetSurfaceRequest,
)


_SCENARIO_PROMPTS = {
    "workshop-registration": "Help me register for the workshop: add a note, choose a date and time, and set my attendance preferences before submitting.",
    "flight-status": (
        "Is SQ 318 still on time tonight? Show me the gate, boarding time, seat, and what I should do next."
    ),
    "restaurant-booking": (
        "Find a quiet table for two at Ember 27 tomorrow evening and let me choose one available time."
    ),
    "medical-appointment": (
        "Find a nearby clinic with flu vaccination appointments this week and let me choose a real slot."
    ),
    "package-tracking": (
        "Where is my package LP4920186 right now, and is it still expected to arrive today?"
    ),
    "hotel-results": (
        "Find me a highly rated Kyoto hotel for 12-15 October near useful transport, with free cancellation."
    ),
    "sourced-answer": (
        "Can I correct or transfer the passenger name on my ticket? Give me the current policy and its source."
    ),
    "revenue-snapshot": (
        "How is August revenue tracking against plan? Give me the few numbers and takeaway I need for stand-up."
    ),
    "task-queue": (
        "What needs my attention before launch today? Put blocked work and near deadlines first."
    ),
    "onboarding-progress": (
        "Where did we get to in workspace setup, and what is the one thing I need to do next?"
    ),
    "export-progress": (
        "Check the customer CSV export I started. I need its real progress, elapsed time, and current ETA."
    ),
    "plan-recommendation": (
        "Which plan fits our 18-person team if we need SSO and shared environments? Keep alternatives visible."
    ),
    "multi-select-handoff": (
        "Show my notification topics and let me change them without breaking the required billing alerts."
    ),
    "quick-feedback": (
        "Let me rate whether the last answer helped, but do not submit anything until I confirm."
    ),
    "profile-form-handoff": (
        "Show my current profile details and let me update my display name, work email, and Singapore phone number."
    ),
    "meeting-slot-handoff": (
        "Find a 30-minute overlap next week for everyone in Singapore time, then let me choose a slot."
    ),
    "conditional-form-handoff": (
        "Why was my production access request rejected, and what exactly must I fix before resubmitting?"
    ),
    "model-comparison": (
        "Compare Luna, Flash, and Sol for support triage on latency, accuracy, and cost, then recommend one."
    ),
    "interactive-quote": (
        "Calculate a CNY quote from the editable quantity and discount without submitting the form."
    ),
    "pricing-comparison": (
        "Compare the real annual cost and limits of Starter, Team, and Enterprise for 18 seats."
    ),
    "retention-trend": (
        "Did retention improve after the onboarding changes? Show the six-month trend and the key evidence."
    ),
    "spend-breakdown": (
        "Where did our August cloud budget go? Show the category breakdown and what changed most."
    ),
    "campaign-channel-compare": (
        "Put together my Monday marketing report: how did each channel do this week against last week?"
    ),
    "support-channel-trend": (
        "Contact volume feels different lately. How have chat, email, and phone moved over the last six weeks?"
    ),
    "support-backlog-mix": (
        "The queue feels heavier this week. How has the open backlog built up by severity since Monday?"
    ),
    "refund-reason-mix": (
        "Refund requests are up this quarter. What are people actually asking to send back, and how many of each?"
    ),
    "vendor-fit-profile": (
        "We have Northwind and Beacon left on the shortlist. How do they score against our five criteria?"
    ),
    "backlog-effort-impact": (
        "Which of the open feature requests give us the most for the least work? Use the estimates we already have."
    ),
    "metered-cost-rings": (
        "What did each metered line actually cost us this month? Just the three billed lines, in dollars."
    ),
    "purchase-review": (
        "Review the full price and renewal terms for 18 annual Team seats before I continue to payment."
    ),
    "production-approval": (
        "Show me the exact scope and safeguards for the pending 10% production rollout before I approve it."
    ),
    "incident-status": (
        "What is the current impact and mitigation for INC-284, and when should I expect the next update?"
    ),
    "meeting-brief": (
        "Brief me for the partner review in 25 minutes. Focus on decisions still open and who needs to act."
    ),
    "support-multi-issue": (
        "Since I switched to Unlimited 5G, my bill, my data allowance, and my welcome coupon all look wrong. "
        "What happened, and what can you fix?"
    ),
    "support-return-exception": (
        "My blender stopped working, but the 30-day return window closed 3 days ago. Can you still do something?"
    ),
    "support-case-follow-up": (
        "What happened with the internet outage complaint I raised two weeks ago? Nobody got back to me."
    ),
    "support-device-compatibility": (
        "Will your Aria mesh system work with the old routers and adapters I already have at home? "
        "Do I need to replace anything?"
    ),
    "support-shared-fault-complaint": (
        "My dinner came an hour late and the soup spilled all over the bag. Who is responsible, and what do I get back?"
    ),
    "knowledge-policy-answer": (
        "What is the hotel limit for my business trip to Tokyo next month, and is there an exception for conference hotels?"
    ),
    "knowledge-migration-synthesis": (
        "We're moving our team from Legacy Workspaces to Spaces. What do we need to do, what could break, "
        "and what works differently?"
    ),
    "knowledge-troubleshooting": (
        "Our scheduled customer CSV export has failed every night since Friday. What's causing it, and how do we fix it?"
    ),
    "knowledge-document-search": (
        "Find everything we have about customer data retention. I need to answer an auditor by Friday."
    ),
    "knowledge-uncertain-answer": (
        "I'm going to work from Lisbon for 8 months. Can I still use the wellness allowance and the medical plan?"
    ),
}


def _action(name: str, label: str, risk: str = "low") -> WidgetActionCapability:
    return WidgetActionCapability(name=name, label=label, risk=risk)  # type: ignore[arg-type]


def _item_action(name: str, label: str, risk: str = "low") -> WidgetActionCapability:
    return WidgetActionCapability(
        name=name,
        label=label,
        risk=risk,  # type: ignore[arg-type]
        payload_schema={
            "type": "object",
            "properties": {"item_id": {"type": "string"}},
            "required": ["item_id"],
            "additionalProperties": False,
        },
        payload_bindings={
            "item_id": WidgetActionPayloadBinding(source="item", path="/id"),
        },
    )


def _scenario(
    scenario_id: str,
    title: str,
    category: str,
    description: str,
    data: dict[str, Any],
    *actions: WidgetActionCapability,
    optional_actions: tuple[WidgetActionCapability, ...] = (),
    state: str = "success",
    locale: str = "en",
    render_capabilities: tuple[str, ...] = (),
) -> WidgetScenarioEntry:
    data = deepcopy(data)
    for group_name in ("items", "metrics", "series", "steps"):
        group = data.get(group_name)
        if not isinstance(group, list):
            continue
        used: set[str] = set()
        for index, item in enumerate(group):
            if not isinstance(item, dict):
                continue
            item_id = item.get("id")
            if not isinstance(item_id, str) or not item_id:
                canonical = json.dumps(
                    item,
                    ensure_ascii=False,
                    sort_keys=True,
                    separators=(",", ":"),
                )
                digest = sha256(f"{scenario_id}:{canonical}".encode()).hexdigest()[:10]
                item_id = f"{group_name[:-1]}_{digest}"
            if item_id in used:
                item_id = f"{item_id}_{index + 1}"
            item["id"] = item_id
            used.add(item_id)
    request = WidgetSurfaceRequest(
        project_id="widget-benchmark",
        benchmark_id=scenario_id,
        question=description,
        data=data,

        allowed_actions=[*actions, *optional_actions],
        required_actions=[action.name for action in actions],
        footprint="medium",
        state=state,  # type: ignore[arg-type]
        style_ref="neutral",
        locale=locale,
        render_capabilities=list(render_capabilities),
    )
    return WidgetScenarioEntry(
        id=scenario_id,
        title=title,
        category=category,
        description=description,
        prompt=_SCENARIO_PROMPTS[scenario_id],
        request=request,
    )


def list_widget_scenarios() -> list[WidgetScenarioEntry]:
    """Cross-domain fixtures for recipe, renderer, and model benchmarks.

    The fields repeat by semantic data shape on purpose. A recipe should stay
    stable when the domain changes from flights to incidents or commerce.
    """

    return [
        _scenario(
            "flight-status",
            "Flight status",
            "summary",
            "Show the current flight outcome, critical timing, and the next safe action.",
            {
                "eyebrow": "SQ 318 · Singapore to London",
                "title": "Boarding starts in 18 minutes",
                "status": "On time",
                "status_tone": "positive",
                "summary": "Gate B7 is confirmed. The walk from security is about 9 minutes.",
                "metrics": [
                    {
                        "id": "gate",
                        "label": "Gate",
                        "value": "B7",
                        "icon": "map-pin",
                        "emphasis": "normal",
                    },
                    {
                        "id": "boarding_time",
                        "label": "Boarding",
                        "value": "22:42",
                        "icon": "clock",
                        "emphasis": "primary",
                    },
                    {
                        "id": "seat",
                        "label": "Seat",
                        "value": "18A",
                        "icon": "user",
                        "emphasis": "normal",
                    },
                ],
                "metric_caption": "Updated 2 minutes ago · Changi Airport",
            },
            _action("flight.open_pass", "Open boarding pass"),
        ),
        _scenario(
            "restaurant-booking",
            "Restaurant booking",
            "host-handoff",
            "Show real restaurant availability with stable slot identities before host checkout.",
            {
                "eyebrow": "Ember 27 · Dempsey Hill",
                "title": "Three dinner times are available",
                "status": "Not booked",
                "status_tone": "warning",
                "summary": "Table for two, quiet indoor seating; the peanut allergy is noted.",
                "items": [
                    {
                        "id": "slot_1830_counter",
                        "title": "18:30",
                        "meta": "Chef counter · 2 seats left",
                        "icon": "calendar-clock",
                    },
                    {
                        "id": "slot_1945_main",
                        "title": "19:45",
                        "meta": "Dining room · best match",
                        "icon": "calendar-clock",
                    },
                    {
                        "id": "slot_2030_main",
                        "title": "20:30",
                        "meta": "Dining room · good availability",
                        "icon": "calendar-clock",
                    },
                ],
                "disclosure": "S$50 deposit per guest; the host confirms the booking after a time is selected.",
            },
            _item_action("reservation.slot.select", "Choose time"),
        ),
        _scenario(
            "medical-appointment",
            "Medical appointment",
            "host-handoff",
            "Show available vaccination appointments without implying that care is already booked.",
            {
                "eyebrow": "Flu vaccination · within 4 km",
                "title": "Three clinic appointments are available",
                "status": "Not booked",
                "status_tone": "info",
                "summary": "All listed clinics accept adults; eligibility is checked again by the provider.",
                "items": [
                    {
                        "id": "clinic_slot_novena_0915",
                        "title": "Novena Medical Centre",
                        "meta": "Thu 09:15 · 1.2 km",
                        "icon": "hospital",
                    },
                    {
                        "id": "clinic_slot_orchard_1140",
                        "title": "Orchard Family Clinic",
                        "meta": "Thu 11:40 · 2.1 km",
                        "icon": "hospital",
                    },
                    {
                        "id": "clinic_slot_tanglin_1620",
                        "title": "Tanglin Health",
                        "meta": "Fri 16:20 · 3.8 km",
                        "icon": "hospital",
                    },
                ],
                "disclosure": "This is availability, not medical advice. The clinic confirms eligibility and booking.",
            },
            _item_action("clinic.slot.select", "Choose appointment"),
        ),
        _scenario(
            "package-tracking",
            "Package tracking",
            "timeline",
            "Explain where a shipment is now, what already happened, and when it should arrive.",
            {
                "eyebrow": "Tracking LP4920186",
                "title": "Out for delivery",
                "status": "Arrives today",
                "summary": "The courier left the Jurong depot at 09:12. Signature is not required.",
                "steps": [
                    {"title": "Order confirmed", "detail": "Mon · 14:08", "state": "done"},
                    {"title": "In regional hub", "detail": "Tue · 02:31", "state": "done"},
                    {"title": "At local depot", "detail": "Today · 07:54", "state": "done"},
                    {"title": "Out for delivery", "detail": "Today · 09:12", "state": "current"},
                    {"title": "Delivered", "detail": "Expected by 18:00", "state": "pending"},
                ],
            },
            _action("shipment.open", "View delivery details"),
        ),
        _scenario(
            "hotel-results",
            "Hotel options",
            "list",
            "Rank a short hotel result set while keeping price, neighborhood, and trade-offs scannable.",
            {
                "eyebrow": "Kyoto · 12–15 October",
                "title": "Four stays worth comparing",
                "status": "Best match first",
                "summary": "All options have guest ratings above 8.7 and free cancellation for 24 hours.",
                "items": [
                    {"title": "The Gate Hotel Kyoto", "meta": "9.2 · Kyoto Station · S$286/night"},
                    {"title": "Ace Hotel Kyoto", "meta": "9.0 · Karasuma · S$314/night"},
                    {"title": "Nohga Kiyomizu", "meta": "8.9 · Higashiyama · S$238/night"},
                    {"title": "Mitsui Garden Kawaramachi", "meta": "8.8 · Central · S$221/night"},
                ],
            },
            _action("hotel.open", "Open selected stay"),
        ),
        _scenario(
            "sourced-answer",
            "Sourced answer",
            "trust",
            "Summarize a policy answer without separating the claims from source and freshness cues.",
            {
                "eyebrow": "Policy answer · checked today",
                "title": "You can change the passenger name once",
                "status": "Source verified",
                "summary": "A spelling correction is free. Transferring the ticket to another person needs manual review.",
                "items": [
                    {"title": "Spelling correction", "meta": "No fee · before check-in"},
                    {"title": "Legal name change", "meta": "Document required · support review"},
                    {"title": "Ticket transfer", "meta": "Not normally allowed · fare rules apply"},
                ],
                "disclosure": "Source: Airline fare rules v4.2 · effective 3 August 2026",
            },
            _action("source.open", "Read the policy source"),
        ),
        _scenario(
            "revenue-snapshot",
            "Revenue snapshot",
            "metrics",
            "Show a compact operating snapshot with period, direction, and one accountable takeaway.",
            {
                "eyebrow": "August 2026 · month to date",
                "title": "Revenue is ahead of plan",
                "status": "+8.4%",
                "summary": "Expansion revenue offset a softer week in new subscriptions.",
                "metrics": [
                    {"label": "Revenue", "value": "$1.28M"},
                    {"label": "New ARR", "value": "$184K"},
                    {"label": "Expansion", "value": "$96K"},
                    {"label": "Churn", "value": "1.7%"},
                ],
                "metric_caption": "Compared with the approved August operating plan",
            },
            _action("revenue.open", "Open full report"),
        ),
        _scenario(
            "task-queue",
            "Task queue",
            "operations",
            "Prioritize an agent task queue with ownership, deadline, and blockers visible before action.",
            {
                "title": "Three tasks need attention",
                "status": "1 blocked",
                "summary": "The legal review blocks publication. The other two tasks can proceed in parallel.",
                "items": [
                    {"title": "Review partner terms", "meta": "Blocked · Legal · due today"},
                    {"title": "Approve final screenshots", "meta": "Ready · Mina · due 15:00"},
                    {"title": "Schedule release note", "meta": "Ready · Alex · due tomorrow"},
                ],
            },
            _action("task.open", "Open selected task"),
        ),
        _scenario(
            "onboarding-progress",
            "Onboarding progress",
            "progress",
            "Make the current setup step and the one next requirement unmistakable.",
            {
                "title": "Connect one data source",
                "status": "Step 3 of 5",
                "summary": "Identity and team access are complete. Choose a read-only source to continue.",
                "steps": [
                    {"title": "Create workspace", "detail": "Completed", "state": "done"},
                    {"title": "Invite team", "detail": "4 members added", "state": "done"},
                    {"title": "Connect data", "detail": "Choose one source", "state": "current"},
                    {"title": "Review permissions", "detail": "Not started", "state": "pending"},
                    {"title": "Publish first agent", "detail": "Not started", "state": "pending"},
                ],
            },
            _action("onboarding.continue", "Connect a data source"),
        ),
        _scenario(
            "export-progress",
            "Export progress",
            "async",
            "Keep a long-running export understandable without inventing progress or hiding the last good result.",
            {
                "eyebrow": "Customer export · CSV",
                "title": "Preparing 84,210 records",
                "status": "Writing files",
                "progress": 68,
                "summary": "Deduplication is complete. The exporter is writing the third of four files.",
                "metrics": [
                    {"label": "Processed", "value": "57,263"},
                    {"label": "Elapsed", "value": "2m 14s"},
                    {"label": "ETA", "value": "~1m"},
                ],
                "metric_caption": "The download link will stay available for 24 hours",
            },
            _action("export.cancel", "Cancel export", "medium"),
        ),
        _scenario(
            "plan-recommendation",
            "Plan recommendation",
            "recommendation",
            "Recommend one option while preserving enough alternatives and trade-offs to challenge it.",
            {
                "title": "Team plan is the best fit",
                "status": "Recommended",
                "summary": "It covers SSO and shared environments without the enterprise support premium.",
                "items": [
                    {"title": "Team", "meta": "$18/user · SSO · shared environments"},
                    {"title": "Starter", "meta": "$9/user · no SSO · 5 environments"},
                    {"title": "Enterprise", "meta": "Custom · SLA · dedicated support"},
                ],
                "disclosure": "Recommendation uses current team size and stated security needs; taxes excluded.",
            },
            _action("plan.select", "Choose Team plan", "medium"),
        ),
        _scenario(
            "multi-select-handoff",
            "Constrained multi-select",
            "host-handoff",
            "Explain a three-item selection limit and hand editing to a trusted host control.",
            {
                "title": "Choose up to three topics",
                "status": "2 of 3 selected",
                "summary": "Product updates and security alerts are selected. Billing alerts are required by policy.",
                "items": [
                    {"title": "Product updates", "meta": "Selected"},
                    {"title": "Security alerts", "meta": "Selected"},
                    {"title": "Billing alerts", "meta": "Required · cannot be disabled"},
                    {"title": "Weekly digest", "meta": "Not selected"},
                ],
                "disclosure": "Editing opens a host-owned form; the generated Widget never changes subscription policy.",
            },
            _action("preferences.edit", "Edit topics", "medium"),
        ),
        _scenario(
            "quick-feedback",
            "Quick feedback",
            "feedback",
            "Ask for one low-friction rating while keeping submission and current aggregate separate.",
            {
                "title": "Was this answer useful?",
                "status": "Not submitted",
                "summary": "Your choice will improve this workspace's retrieval settings.",
                "items": [
                    {"title": "Yes, it solved my problem", "meta": "68 responses"},
                    {"title": "Partly, but I needed more detail", "meta": "21 responses"},
                    {"title": "No, it missed the question", "meta": "7 responses"},
                ],
                "disclosure": "Selecting an option does not submit until you confirm.",
            },
            _action("feedback.open", "Choose and submit feedback"),
        ),
        _scenario(
            "profile-form-handoff",
            "Short profile form",
            "host-handoff",
            "Edit three common fields in a governed Widget, then submit typed values to the Host.",
            {
                "title": "Update your contact details",
                "status": "Unsaved",
                "summary": "Common formatting is checked here. The authenticated host validates again before saving.",
                "form": {
                    "display_name": "Mina Chen",
                    "email": "mina@example.com",
                    "phone": "+65 9123 4567",
                },
                "fields": [
                    {
                        "field_id": "display_name",
                        "value_path": "form/display_name",
                        "label": "Display name",
                        "input": "text",
                        "validation": "none",
                        "required": True,
                        "icon": "user",
                        "hint": "Shown to teammates",
                    },
                    {
                        "field_id": "email",
                        "value_path": "form/email",
                        "label": "Work email",
                        "input": "email",
                        "validation": "email",
                        "required": True,
                        "icon": "mail",
                        "hint": "Used for account updates",
                    },
                    {
                        "field_id": "phone",
                        "value_path": "form/phone",
                        "label": "Singapore phone",
                        "input": "tel",
                        "validation": "phone-sg",
                        "required": True,
                        "icon": "phone",
                        "hint": "Local or +65 format",
                    },
                ],
                "errors": {
                    "display_name": "",
                    "email": "",
                    "phone": "",
                },
                "disclosure": "Saving is a Host action; the renderer never changes the account directly.",
            },
            WidgetActionCapability(
                name="profile.save",
                label="Save profile",
                risk="medium",
                payload_schema={
                    "type": "object",
                    "properties": {
                        "display_name": {"type": "string"},
                        "email": {"type": "string"},
                        "phone": {"type": "string"},
                    },
                    "required": ["display_name", "email", "phone"],
                    "additionalProperties": False,
                },
                payload_bindings={
                    "display_name": WidgetActionPayloadBinding(
                        source="data", path="/form/display_name"
                    ),
                    "email": WidgetActionPayloadBinding(source="data", path="/form/email"),
                    "phone": WidgetActionPayloadBinding(source="data", path="/form/phone"),
                },
            ),
        ),
        _scenario(
            "meeting-slot-handoff",
            "Meeting slot",
            "host-handoff",
            "Summarize timezone and availability before opening the host date and time picker.",
            {
                "eyebrow": "30-minute review · Singapore time",
                "title": "Four slots are available next week",
                "status": "Timezone confirmed",
                "summary": "All attendees overlap on Tuesday and Thursday afternoons.",
                "items": [
                    {"title": "Tuesday 1 September", "meta": "14:00 · 16:30"},
                    {"title": "Thursday 3 September", "meta": "13:30 · 15:00"},
                ],
                "disclosure": "The host calendar checks availability again before creating the event.",
            },
            _action("calendar.pick_slot", "Choose a time", "medium"),
        ),
        _scenario(
            "conditional-form-handoff",
            "Conditional request form",
            "host-handoff",
            "Show current request state and server rejection before handing conditional fields back to the host.",
            {
                "eyebrow": "Environment access request",
                "title": "One field needs attention",
                "status": "Changes required",
                "summary": "Production access needs an incident or release reference. Your other entries were preserved.",
                "items": [
                    {"title": "Environment", "meta": "Production"},
                    {"title": "Duration", "meta": "2 hours"},
                    {"title": "Reference", "meta": "Missing · required for production"},
                ],
                "disclosure": "The host revalidates policy and request version on every submission.",
            },
            _action("access.edit_request", "Fix request", "high"),
            state="error",
        ),
        _scenario(
            "model-comparison",
            "Model comparison",
            "comparison",
            "Compare three model options on the few attributes that change this workload decision.",
            {
                "eyebrow": "Support triage workload",
                "title": "Luna leads on latency and cost",
                "status": "3 options",
                "summary": "Sol is strongest on complex escalation. Flash is the middle choice for mixed traffic.",
                "columns": [{"label": "Luna"}, {"label": "Flash"}, {"label": "Sol"}],
                "rows": [
                    {
                        "label": "Median latency",
                        "cells": [
                            {"value": "1.2s", "highlight": True},
                            {"value": "1.8s", "highlight": False},
                            {"value": "3.4s", "highlight": False},
                        ],
                    },
                    {
                        "label": "Tool accuracy",
                        "cells": [
                            {"value": "94%", "highlight": False},
                            {"value": "95%", "highlight": False},
                            {"value": "98%", "highlight": True},
                        ],
                    },
                    {
                        "label": "Cost / 1K",
                        "cells": [
                            {"value": "$0.42", "highlight": True},
                            {"value": "$0.61", "highlight": False},
                            {"value": "$1.34", "highlight": False},
                        ],
                    },
                    {
                        "label": "Best use",
                        "cells": [
                            {"value": "Triage", "highlight": True},
                            {"value": "Mixed", "highlight": False},
                            {"value": "Escalation", "highlight": False},
                        ],
                    },
                ],
                "comparison_caption": "Pilot results · 2,400 anonymized tickets · August 2026",
            },
            _action("model.select", "Use Luna for this workflow", "medium"),
        ),
        _scenario(
            "interactive-quote",
            "Interactive quote",
            "calculation",
            "Calculate subtotal, discount saving, and rounded CNY total from editable quote inputs.",
            {
                "quote": {
                    "unit_price_minor": 2900,
                    "currency": "CNY",
                },
                "form": {
                    "quantity": "10",
                    "discount_bps": "10000",
                },
                "discount_options": [
                    {"value": "10000", "label": "不打折"},
                    {"value": "9000", "label": "九折"},
                ],
            },
            locale="zh-CN",
            render_capabilities=("local-calculation-v1",),
        ),
        _scenario(
            "pricing-comparison",
            "Pricing comparison",
            "commerce",
            "Compare total recurring cost, limits, and terms without letting a discount hide the bill.",
            {
                "eyebrow": "Annual billing · 18 seats",
                "title": "Team saves $1,944 per year",
                "status": "Taxes excluded",
                "summary": "Enterprise only becomes cheaper if dedicated support replaces an existing contract.",
                "columns": [{"label": "Starter"}, {"label": "Team"}, {"label": "Enterprise"}],
                "rows": [
                    {
                        "label": "Monthly total",
                        "cells": [
                            {"value": "$162", "highlight": False},
                            {"value": "$324", "highlight": True},
                            {"value": "Custom", "highlight": False},
                        ],
                    },
                    {
                        "label": "Annual total",
                        "cells": [
                            {"value": "$1,944", "highlight": False},
                            {"value": "$3,888", "highlight": True},
                            {"value": "Custom", "highlight": False},
                        ],
                    },
                    {
                        "label": "SSO",
                        "cells": [
                            {"value": "No", "highlight": False},
                            {"value": "Included", "highlight": True},
                            {"value": "Included", "highlight": False},
                        ],
                    },
                    {
                        "label": "Support",
                        "cells": [
                            {"value": "Email", "highlight": False},
                            {"value": "Priority", "highlight": True},
                            {"value": "Dedicated", "highlight": False},
                        ],
                    },
                ],
                "comparison_caption": "Prices use current seat count; plan changes are prorated by the billing host.",
                "disclosure": "This Widget reviews the quote. The billing host calculates tax, eligibility, and final total.",
            },
            _action("billing.review", "Review Team quote", "high"),
        ),
        _scenario(
            "retention-trend",
            "Retention trend",
            "chart",
            "Pair a compact trend chart with one sourced takeaway and readable values.",
            {
                "eyebrow": "Six-month cohort trend",
                "title": "Retention recovered after onboarding changes",
                "status": "+7 points",
                "summary": "The June cohort is the first to remain above 80% through month three.",
                "series": [
                    {"label": "Mar", "value": 72, "emphasis": "normal"},
                    {"label": "Apr", "value": 74, "emphasis": "normal"},
                    {"label": "May", "value": 76, "emphasis": "normal"},
                    {"label": "Jun", "value": 83, "emphasis": "normal"},
                    {"label": "Jul", "value": 84, "emphasis": "normal"},
                    {"label": "Aug", "value": 86, "emphasis": "primary"},
                ],
                "chart_caption": "Month-three retained workspaces · internal analytics · UTC",
            },
            _action("analytics.open", "Open cohort report"),
        ),
        _scenario(
            "spend-breakdown",
            "Spend breakdown",
            "chart",
            "Show category spend with a clear denominator and no reliance on color alone.",
            {
                "eyebrow": "August cloud spend · $48,260 total",
                "title": "Inference is now the largest category",
                "status": "42% of total",
                "summary": "Caching reduced database spend, while evaluation traffic increased inference usage.",
                "series": [
                    {"label": "Inference", "value": 20269},
                    {"label": "Database", "value": 10135},
                    {"label": "Storage", "value": 7239},
                    {"label": "Observability", "value": 6515},
                    {"label": "Network", "value": 4102},
                ],
                "chart_caption": "USD · settled invoices through 26 August 2026",
            },
            _action("spend.open", "View cost explorer"),
        ),
        _scenario(
            "campaign-channel-compare",
            "Channel comparison",
            "chart",
            "Compare two periods across channels the tool returned, without deciding the shape in advance.",
            {
                "eyebrow": "Week 38 · marketing daily report",
                "title": "Paid search carried the week, referral gave ground back",
                "status": "+9% week over week",
                "summary": "Search and social both grew; referral lost most of what it gained last week.",
                "series": [
                    {"label": "Paid search", "this_week": 4820, "last_week": 4110},
                    {"label": "Organic", "this_week": 3960, "last_week": 3840},
                    {"label": "Social", "this_week": 2570, "last_week": 1980},
                    {"label": "Referral", "this_week": 1240, "last_week": 1710},
                    {"label": "Email", "this_week": 980, "last_week": 940},
                ],
                "series_labels": ["This week", "Last week"],
                "chart_title": "Sessions by channel",
                "chart_unit": "sessions",
                "chart_caption": "Sessions · 15-21 September 2026 against the week before · web analytics",
            },
            _action("analytics.channels.open", "Open channel report"),
        ),
        _scenario(
            "support-channel-trend",
            "Contact channel trend",
            "chart",
            "Show how several contact channels moved together, leaving the reading to the person.",
            {
                "eyebrow": "Support desk · weeks 33-38",
                "title": "Chat is absorbing the volume email used to carry",
                "status": "Chat +48%",
                "summary": "Total contacts barely moved, so this is routing rather than more demand.",
                "series": [
                    {"label": "W33", "chat": 610, "email": 880, "phone": 240},
                    {"label": "W34", "chat": 690, "email": 820, "phone": 236},
                    {"label": "W35", "chat": 742, "email": 770, "phone": 251},
                    {"label": "W36", "chat": 806, "email": 701, "phone": 244},
                    {"label": "W37", "chat": 863, "email": 648, "phone": 238},
                    {"label": "W38", "chat": 902, "email": 596, "phone": 247},
                ],
                "series_labels": ["Chat", "Email", "Phone"],
                "chart_title": "Weekly contacts by channel",
                "chart_unit": "contacts",
                "chart_caption": "Contacts opened per week · support desk · weeks 33-38 of 2026",
            },
        ),
        _scenario(
            "support-backlog-mix",
            "Backlog by severity",
            "chart",
            "Show how a running total built up out of parts the tool named, without deciding the shape in advance.",
            {
                "eyebrow": "Support desk \u00b7 open backlog",
                "title": "The backlog grew on the low-severity end, not the urgent one",
                "status": "P1 never above 6",
                "summary": (
                    "Seven days of open tickets: the total climbed 42 to 56 and eased back, "
                    "while the high-severity band stayed in single digits."
                ),
                "flows": [
                    {"label": "09-14", "low": 26, "medium": 12, "high": 4},
                    {"label": "09-15", "low": 28, "medium": 14, "high": 5},
                    {"label": "09-16", "low": 31, "medium": 13, "high": 4},
                    {"label": "09-17", "low": 30, "medium": 15, "high": 6},
                    {"label": "09-18", "low": 34, "medium": 17, "high": 5},
                    {"label": "09-19", "low": 33, "medium": 16, "high": 4},
                    {"label": "09-20", "low": 29, "medium": 14, "high": 3},
                ],
                "series_labels": ["Low", "Medium", "High"],
                "chart_title": "Open tickets by severity",
                "chart_unit": "tickets",
                "chart_caption": "Tickets open at 18:00 each day \u00b7 14-20 September 2026 \u00b7 support desk",
            },
            _action("support.backlog.open", "Open the backlog"),
        ),
        _scenario(
            "refund-reason-mix",
            "Refund reasons",
            "chart",
            "Split one quarter's requests into the reasons the tool returned, leaving the totals to the caller.",
            {
                "eyebrow": "Returns \u00b7 Q3 2026",
                "title": "Damage in transit is now the biggest single reason to refund",
                "status": "520 requests",
                "summary": (
                    "Damage and sizing together account for most of the queue; the rest are "
                    "spread thin enough that no single fix covers them."
                ),
                "shares": [
                    {"label": "Arrived damaged", "requests": 186},
                    {"label": "Wrong size", "requests": 142},
                    {"label": "Late delivery", "requests": 97},
                    {"label": "Changed mind", "requests": 64},
                    {"label": "Duplicate order", "requests": 31},
                ],
                "series_labels": ["Requests"],
                "chart_title": "Refund requests by reason",
                "chart_unit": "requests",
                "chart_caption": "Approved refund requests \u00b7 1 July to 30 September 2026 \u00b7 returns system",
            },
            _action("returns.queue.open", "Open the returns queue"),
        ),
        _scenario(
            "vendor-fit-profile",
            "Vendor fit profile",
            "chart",
            "Compare two shortlisted vendors on scores the evaluation already produced, without ranking them for the reader.",
            {
                "eyebrow": "Vendor evaluation \u00b7 shortlist of two",
                "title": "Northwind wins on security, Beacon on support and price",
                "status": "5 criteria scored",
                "summary": (
                    "Neither vendor leads everywhere: the choice depends on whether the "
                    "security gap or the support gap costs more this year."
                ),
                "scores": [
                    {"label": "Uptime", "northwind": 0.86, "beacon": 0.62},
                    {"label": "Support", "northwind": 0.72, "beacon": 0.88},
                    {"label": "Pricing", "northwind": 0.55, "beacon": 0.74},
                    {"label": "Security", "northwind": 0.91, "beacon": 0.58},
                    {"label": "Roadmap", "northwind": 0.64, "beacon": 0.79},
                ],
                "series_labels": ["Northwind", "Beacon"],
                "chart_title": "Weighted fit score by criterion",
                "chart_unit": "score 0-1",
                "chart_caption": "Scores normalised by the evaluation team \u00b7 September 2026 \u00b7 five criteria",
            },
            _action("procurement.shortlist.open", "Open the evaluation"),
        ),
        _scenario(
            "backlog-effort-impact",
            "Effort against impact",
            "chart",
            "Place open requests against two estimates the backlog already carries, leaving the call to the reader.",
            {
                "eyebrow": "Product backlog \u00b7 open requests",
                "title": "Bulk export is the cheap one; SSO is the one customers keep asking for",
                "status": "6 open requests",
                "summary": (
                    "Effort is in story points and impact is the weighted customer score; "
                    "the bubble is how many accounts asked for it."
                ),
                "points": [
                    {"label": "Bulk export", "effort": 2, "impact": 8, "accounts": 14},
                    {"label": "SSO", "effort": 5, "impact": 9, "accounts": 22},
                    {"label": "Dark mode", "effort": 1, "impact": 4, "accounts": 9},
                    {"label": "Audit log", "effort": 8, "impact": 7, "accounts": 11},
                    {"label": "Webhooks", "effort": 6, "impact": 5, "accounts": 17},
                    {"label": "Mobile share", "effort": 3, "impact": 3, "accounts": 7},
                ],
                "series_labels": ["Effort", "Impact", "Accounts asking"],
                "chart_title": "Open requests by effort and impact",
                "chart_caption": "Estimates from the September grooming session \u00b7 product backlog",
            },
            _action("backlog.open", "Open the backlog"),
        ),
        _scenario(
            "metered-cost-rings",
            "Metered cost",
            "chart",
            "Compare a handful of amounts that share one unit, without inventing a limit the plan did not state.",
            {
                "eyebrow": "Billing \u00b7 September to date",
                "title": "API calls are carrying the bill this month",
                "status": "20 days into the cycle",
                "summary": (
                    "All three lines are dollars billed so far, which is what makes them "
                    "comparable; the plan's own allowance is on the invoice, not in this card."
                ),
                "gauges": [
                    {"label": "API calls", "billed_usd": 812},
                    {"label": "Storage", "billed_usd": 540},
                    {"label": "Seats", "billed_usd": 233},
                ],
                "series_labels": ["Billed"],
                "chart_title": "Metered cost by line",
                "chart_unit": "USD",
                "chart_caption": "Billed to 20 September 2026 \u00b7 billing system",
            },
            _action("billing.usage.open", "Open the usage report"),
        ),
        _scenario(
            "purchase-review",
            "Purchase review",
            "confirmation",
            "Review item, fees, destination, and cancellation terms before a host-owned purchase confirmation.",
            {
                "eyebrow": "Purchase review · not yet placed",
                "title": "One annual Team subscription",
                "status": "Ready for host confirmation",
                "summary": "The subscription starts today for 18 seats and renews on 27 August 2027.",
                "metrics": [
                    {"label": "Subtotal", "value": "$3,888"},
                    {"label": "Tax", "value": "$349.92"},
                    {"label": "Total", "value": "$4,237.92"},
                ],
                "metric_caption": "USD · billed annually to Acme Studio",
                "disclosure": "The billing host rechecks tax, seat eligibility, and price before asking for final confirmation.",
            },
            _action("purchase.review_in_host", "Continue to secure confirmation", "high"),
            state="approval",
        ),
        _scenario(
            "production-approval",
            "Production approval",
            "approval",
            "Expose scope, actor, impact, reversibility, and expiry before a trusted high-risk approval.",
            {
                "eyebrow": "High-risk action · production",
                "title": "Approve a 10% traffic rollout",
                "status": "Second approver required",
                "summary": "Release api-2026.08.27 would receive 10% of production traffic for 30 minutes.",
                "metrics": [
                    {"label": "Scope", "value": "10%"},
                    {"label": "Duration", "value": "30m"},
                    {"label": "Rollback", "value": "Automatic"},
                ],
                "metric_caption": "Requested by Mina Chen · expires at 18:30 SGT",
                "disclosure": "Authentication, policy checks, the second approval, and execution happen only in the deployment host.",
            },
            _action("deployment.open_approval", "Open trusted approval", "high"),
            state="approval",
        ),
        _scenario(
            "incident-status",
            "Incident status",
            "operations",
            "Keep an incident's impact, current mitigation, and next update visible under pressure.",
            {
                "eyebrow": "INC-284 · API latency",
                "title": "Latency is recovering",
                "status": "Monitoring",
                "summary": "p95 is back below 900 ms after routing traffic away from one unhealthy region.",
                "steps": [
                    {"title": "Alert triggered", "detail": "16:08 · p95 above 3s", "state": "done"},
                    {"title": "Incident declared", "detail": "16:12 · SEV-2", "state": "done"},
                    {"title": "Traffic shifted", "detail": "16:24 · 40% rerouted", "state": "done"},
                    {
                        "title": "Monitor recovery",
                        "detail": "Current · next update 17:00",
                        "state": "current",
                    },
                ],
                "disclosure": "Source: incident timeline · last updated 16:47 SGT",
            },
            _action("incident.open", "Open incident room"),
        ),
        _scenario(
            "meeting-brief",
            "Meeting brief",
            "summary",
            "Turn prepared meeting data into a concise brief with decisions and unresolved items.",
            {
                "eyebrow": "Partner review · starts in 25 minutes",
                "title": "Two decisions need agreement",
                "status": "6 attendees",
                "summary": "The commercial terms are aligned. Ownership of launch support and analytics remains open.",
                "items": [
                    {
                        "title": "Launch support owner",
                        "meta": "Open · propose LittlePress solutions",
                    },
                    {"title": "Analytics retention", "meta": "Open · partner requests 24 months"},
                    {"title": "Marketplace listing", "meta": "Agreed · joint announcement"},
                ],
                "disclosure": "Prepared from the agenda, last meeting notes, and the signed draft agreement.",
            },
            _action("meeting.open_notes", "Open meeting notes"),
        ),
        _scenario(
            "workshop-registration", "Workshop registration", "form",
            "Complete a multi-tab form with typed controls and submit the latest values to the Host.",
            {
                "title": "Join the workshop",
                "summary": "Choose a session and your preferences. Your registration is sent only when you submit.",
                "form": {"note": "", "date": "2026-10-12", "time": "09:30", "language": "en",
                         "attendance": "online", "topics": ["ui"], "experience": 2, "consent": False},
                "choices": {
                    "languages": [{"value": "en", "label": "English"}, {"value": "zh", "label": "简体中文"}],
                    "attendance": [{"value": "online", "label": "Online"}, {"value": "in-person", "label": "In person"}],
                    "topics": [{"value": "ui", "label": "UI design"}, {"value": "accessibility", "label": "Accessible interfaces"}, {"value": "native", "label": "Native rendering"}],
                },
                "fields": [
                    {"field_id": "note", "value_path": "form/note", "label": "What would you like to learn?", "input": "textarea", "rows": 4, "placeholder": "Add a few details", "tab": "Session"},
                    {"field_id": "date", "value_path": "form/date", "label": "Session date", "input": "date", "required": True, "min": "2026-10-01", "max": "2026-10-31", "tab": "Session"},
                    {"field_id": "time", "value_path": "form/time", "label": "Start time", "input": "time", "required": True, "min": "09:00", "max": "18:00", "tab": "Session"},
                    {"field_id": "language", "value_path": "form/language", "label": "Language", "input": "select", "options_path": "choices/languages", "required": True, "tab": "Session"},
                    {"field_id": "attendance", "value_path": "form/attendance", "label": "Attendance", "input": "radio-group", "options_path": "choices/attendance", "required": True, "tab": "Preferences"},
                    {"field_id": "topics", "value_path": "form/topics", "label": "Topics", "input": "checkbox-group", "options_path": "choices/topics", "required": True, "tab": "Preferences"},
                    {"field_id": "experience", "value_path": "form/experience", "label": "Years of experience", "input": "slider", "min": 0, "max": 10, "step": 1, "tab": "Preferences"},
                    {"field_id": "consent", "value_path": "form/consent", "label": "I agree to receive workshop updates", "input": "checkbox", "required": True, "tab": "Preferences"},
                ],
            },
            WidgetActionCapability(
                name="workshop.register", label="Submit registration", risk="low",
                payload_schema={"type": "object", "properties": {
                    "note": {"type": "string"}, "date": {"type": "string"}, "time": {"type": "string"},
                    "language": {"type": "string"}, "attendance": {"type": "string"},
                    "topics": {"type": "array", "items": {"type": "string"}},
                    "experience": {"type": "number"}, "consent": {"type": "boolean", "const": True},
                }, "required": ["note", "date", "time", "language", "attendance", "topics", "experience", "consent"], "additionalProperties": False},
                payload_bindings={key: WidgetActionPayloadBinding(source="data", path=f"/form/{key}") for key in ["note", "date", "time", "language", "attendance", "topics", "experience", "consent"]},
            ),
        ),
        *_support_scenarios(),
        *_knowledge_scenarios(),
    ]


def _support_scenarios() -> list[WidgetScenarioEntry]:
    """Customer-service results whose findings, certainty, and next steps vary per case.

    These fixtures carry raw agent findings instead of recipe-shaped fields and
    leave the recipe open, so authoring has to decide what to show.
    """

    return [
        _scenario(
            "support-multi-issue",
            "Several account issues",
            "support",
            "Explain several related account issues whose findings and resolution paths differ.",
            {
                "title": "Two of three issues are confirmed",
                "summary": (
                    "The plan change caused a missing credit and a delayed data allowance. "
                    "The welcome coupon could not be verified."
                ),
                "account": {
                    "account_ref": "ACC-77310-SG",
                    "plan_before": "Flex 40GB · S$38/mo",
                    "plan_after": "Unlimited 5G · S$58/mo",
                    "changed_at": "2026-08-19T14:02:00+08:00",
                    "channel": "app",
                },
                "issues": [
                    {
                        "issue_id": "billing_proration",
                        "topic": "Bill",
                        "customer_claim": "Charged twice in August",
                        "finding": "Confirmed",
                        "confidence": 0.93,
                        "evidence": [
                            {
                                "type": "invoice_line",
                                "ref": "INV-2608-114",
                                "text": "Flex 40GB · full month · S$38.00",
                            },
                            {
                                "type": "invoice_line",
                                "ref": "INV-2608-114",
                                "text": "Unlimited 5G · prorated 13 days · S$24.33",
                            },
                            {
                                "type": "billing_rule",
                                "ref": "KB-BILL-021",
                                "text": "Plan changes after the 15th credit the unused days of the old plan.",
                            },
                        ],
                        "missing_credit": "S$16.77",
                        "resolution": {
                            "status": "can_fix_now",
                            "option": "Apply a S$16.77 credit to the September bill",
                        },
                    },
                    {
                        "issue_id": "data_allowance",
                        "topic": "Data",
                        "customer_claim": "Still capped at 40GB",
                        "finding": "Confirmed, now fixed",
                        "confidence": 0.81,
                        "evidence": [
                            {
                                "type": "network_profile",
                                "ref": "NP-sync-0819",
                                "text": "Profile sync failed at 14:05 and succeeded on retry at 09:12 on 21 Aug.",
                            },
                            {
                                "type": "usage",
                                "ref": "USG-0821",
                                "text": "Throttled for 1 day 19 hours after passing 40GB.",
                            },
                        ],
                        "resolution": {
                            "status": "resolved",
                            "note": (
                                "Unlimited profile active since 21 Aug 09:12. The throttled period may qualify "
                                "for a goodwill credit, which only an agent can approve."
                            ),
                        },
                    },
                    {
                        "issue_id": "welcome_coupon",
                        "topic": "Coupon",
                        "customer_claim": "S$20 welcome coupon missing",
                        "finding": "Unclear",
                        "confidence": 0.34,
                        "evidence": [
                            {
                                "type": "promotion_terms",
                                "ref": "PROMO-WELCOME5G",
                                "text": "For new Unlimited 5G sign-ups; plan changes are not mentioned.",
                            },
                            {
                                "type": "marketing_email",
                                "ref": "EDM-0812",
                                "text": "“Upgrade today and get S$20 off” · sent 12 Aug",
                            },
                        ],
                        "resolution": {
                            "status": "needs_agent",
                            "note": "The promotion terms and the email disagree about plan changes.",
                        },
                    },
                ],
                "not_checked": ["Roaming charges on the same bill", "Device instalment plan"],
                "agent_trace": {
                    "tools": [
                        "billing.get_invoice",
                        "network.profile_history",
                        "promo.lookup",
                        "kb.search",
                    ],
                    "latency_ms": 4120,
                    "kb_hits": 7,
                },
            },
            _action("billing.credit.apply", "Apply S$16.77 credit", "medium"),
            optional_actions=(
                _action("billing.statement.open", "View August statement"),
                _action("support.handoff", "Ask an agent about the rest"),
            ),
        ),
        _scenario(
            "support-return-exception",
            "Late return request",
            "support",
            "Explain a request outside the standard policy and the conditional options that remain.",
            {
                "title": "A standard return is closed, but two paths may work",
                "summary": (
                    "The order was delivered 33 days ago. The fault may be covered by warranty, "
                    "and a goodwill refund needs a manual review."
                ),
                "order": {
                    "order_no": "SO-5520-8841",
                    "item": "Vortex Pro 1200W blender",
                    "sku": "VX-1200-BLK",
                    "price": "S$189.00",
                    "delivered_on": "2026-08-15",
                    "return_window_days": 30,
                    "days_since_delivery": 33,
                    "payment": "Visa ending 4417",
                    "seller": "Vortex Official Store",
                },
                "customer_report": {
                    "symptom": "Motor stops after about 5 seconds and smells hot",
                    "photos_attached": 0,
                    "usage": "Smoothies, about once a day",
                },
                "policy_checks": [
                    {
                        "policy": "Standard return",
                        "ref": "RET-01 v7",
                        "result": "not_eligible",
                        "reason": "Outside the 30-day window by 3 days",
                    },
                    {
                        "policy": "Manufacturer warranty",
                        "ref": "WAR-VX 2025",
                        "result": "likely_eligible",
                        "reason": "12-month motor warranty; overheating is a listed defect",
                        "uncertainty": (
                            "Damage from running longer than 60 seconds is excluded, and usage is not confirmed."
                        ),
                    },
                    {
                        "policy": "Goodwill exception",
                        "ref": "RET-EXC-03",
                        "result": "possible",
                        "reason": "Allowed up to 7 days late for a defective item at team lead discretion",
                        "approval_rate_last_90_days": "62%",
                    },
                ],
                "options": [
                    {
                        "option_id": "warranty_repair",
                        "label": "Warranty repair or replacement",
                        "outcome": "Replacement unit if the service centre confirms the fault",
                        "turnaround": "7-12 business days",
                        "cost_to_customer": "S$0 · free pickup",
                        "needs": ["Proof of purchase (on file)", "A short video of the fault"],
                    },
                    {
                        "option_id": "goodwill_refund",
                        "label": "Goodwill refund",
                        "outcome": "Full refund to Visa ending 4417 if approved",
                        "turnaround": "Decision in 1-2 business days; refund 5-7 days later",
                        "cost_to_customer": "S$0",
                        "needs": ["Team lead approval", "Item returned, in the original box if possible"],
                        "risk": "Not guaranteed",
                    },
                ],
                "notes_for_agent": (
                    "Customer has 2 previous orders and no returns. Do not promise the goodwill refund."
                ),
            },
            optional_actions=(
                _action("returns.warranty.start", "Start warranty claim"),
                _action("returns.exception.request", "Request goodwill refund", "medium"),
            ),
        ),
        _scenario(
            "support-case-follow-up",
            "Open case follow-up",
            "support",
            "Reconstruct an old case from scattered records, including promises that were not kept.",
            {
                "title": "Your case is still open, with one missed promise",
                "summary": (
                    "A technician fixed the line on 9 Sep, but the promised service credit has not appeared "
                    "and nobody closed the case."
                ),
                "case": {
                    "case_id": "CS-2026-0902-5531",
                    "opened": "2026-09-02T20:41:00+08:00",
                    "channel": "chat",
                    "category": "Fibre outage",
                    "priority": "P3",
                    "owner_team": "Home Broadband Tier 2",
                    "system_status": "Pending customer",
                    "sla_breached": True,
                },
                "history": [
                    {
                        "at": "2026-09-02 20:41",
                        "by": "Chat assistant",
                        "event": "Outage reported; line test failed at the fibre terminal",
                    },
                    {
                        "at": "2026-09-03 10:15",
                        "by": "Farah · Tier 1",
                        "event": "Escalated to Tier 2",
                        "promise": "Callback within 24 hours",
                    },
                    {
                        "at": "2026-09-05 16:02",
                        "by": "Tier 2",
                        "event": "Technician booked for 9 Sep, 2-6pm",
                    },
                    {
                        "at": "2026-09-09 17:48",
                        "by": "Technician",
                        "event": "Replaced the fibre patch cord; line test passed",
                    },
                    {
                        "at": "2026-09-10 09:30",
                        "by": "Daniel · Tier 2",
                        "event": "Told the customer a S$15 service credit would be applied",
                        "promise": "Credit on the next bill",
                    },
                    {
                        "at": "2026-09-10 09:31",
                        "by": "System",
                        "event": "Status changed to Pending customer",
                    },
                ],
                "promises": [
                    {
                        "promise": "Callback within 24 hours",
                        "made_on": "2026-09-03",
                        "kept": False,
                        "evidence": "No outbound call logged between 3 and 5 Sep",
                    },
                    {
                        "promise": "S$15 service credit on the next bill",
                        "made_on": "2026-09-10",
                        "kept": "unknown",
                        "evidence": "No credit adjustment found; the September bill is issued on 25 Sep",
                    },
                ],
                "line_health": {
                    "last_test": "2026-09-16T08:00:00+08:00",
                    "result": "pass",
                    "dropouts_last_7_days": 0,
                },
                "open_questions": [
                    "Whether the credit request was submitted in the billing tool",
                    "Why the case is Pending customer when no customer action was requested",
                ],
            },
        ),
        _scenario(
            "support-device-compatibility",
            "Device compatibility",
            "support",
            "Judge compatibility across the customer's existing devices when evidence quality differs.",
            {
                "title": "One device works, one partly works, one is unknown",
                "summary": (
                    "Aria works with your ISP router in bridge mode. The old TP-Link can only be a wired "
                    "access point, and there is no data for the powerline adapters."
                ),
                "product": {
                    "name": "Aria Mesh AX3000 (3-pack)",
                    "wifi": "Wi-Fi 6",
                    "wan": "1 GbE",
                    "backhaul": "Wireless or Ethernet",
                    "firmware": "2.4.18",
                },
                "customer_devices": [
                    {
                        "device": "ISP router · Huawei HG8145X6",
                        "identified_from": "ISP profile for the delivery address",
                        "compatibility": "works",
                        "confidence": "high",
                        "how": "Set the ISP router to bridge mode, then connect the Aria WAN port to LAN 1.",
                        "caveats": [
                            "Bridge mode turns off the ISP router's own Wi-Fi",
                            "The IPTV port keeps working",
                        ],
                        "references": ["KB-ARIA-112"],
                    },
                    {
                        "device": "TP-Link Archer C7 (v2, 2015)",
                        "identified_from": "Customer message",
                        "compatibility": "partial",
                        "confidence": "medium",
                        "how": "Use it only as a wired access point in a different room.",
                        "caveats": [
                            "Cannot join the Aria mesh",
                            "Creates a second Wi-Fi name unless renamed",
                            "Community reports dropped connections when moving between Archer and Aria",
                        ],
                        "references": ["KB-ARIA-140", "COMMUNITY-88213"],
                    },
                    {
                        "device": "Unknown powerline adapters",
                        "identified_from": "Customer message: “some plug-in adapters from the previous owner”",
                        "compatibility": "unknown",
                        "confidence": "low",
                        "how": None,
                        "caveats": [
                            "Aria supports Ethernet backhaul, but the adapter brand and speed are unknown",
                            "In lab tests, HomePlug AV2 adapters under 600 Mbps were slower than wireless backhaul",
                        ],
                        "references": ["LAB-NOTE-PL-03"],
                    },
                ],
                "recommendation": {
                    "replacement_required": False,
                    "suggested_setup": (
                        "Start with the ISP router in bridge mode and three Aria nodes. Keep the Archer unplugged "
                        "unless a wired room still has weak coverage."
                    ),
                    "ask_customer": "The brand and model printed on the powerline adapters",
                },
                "home_profile": {
                    "size": "4-room HDB flat, about 90 m²",
                    "floors": 1,
                    "isp_plan": "1 Gbps fibre",
                },
            },
            optional_actions=(_action("catalog.compatibility.open", "Open compatibility list"),),
        ),
        _scenario(
            "support-shared-fault-complaint",
            "Late and damaged delivery",
            "support",
            "Separate responsibility across several parties and show which remedies are available now.",
            {
                "title": "The delay and the spill have different causes",
                "summary": (
                    "The restaurant handed over the order 38 minutes late. The spill is likely packaging, "
                    "but courier handling cannot be ruled out without a photo."
                ),
                "order": {
                    "order_id": "FD-88-20260916-3312",
                    "restaurant": "Pho Saigon · Tanjong Pagar",
                    "placed_at": "19:02",
                    "promised_at": "19:40",
                    "delivered_at": "20:41",
                    "total": "S$42.60",
                    "lines": [
                        {"name": "Beef pho (large)", "price": "S$16.90", "reported": "spilled"},
                        {"name": "Spring rolls", "price": "S$8.50", "reported": "soaked"},
                        {"name": "Iced coffee", "price": "S$5.20", "reported": "no problem reported"},
                    ],
                    "delivery_fee": "S$3.99",
                    "priority_fee": "S$2.00",
                },
                "delivery_events": [
                    {"event": "Restaurant accepted", "at": "19:04"},
                    {"event": "Courier arrived at restaurant", "at": "19:21"},
                    {"event": "Order handed to courier", "at": "19:59", "note": "Courier waited 38 min"},
                    {
                        "event": "Second pickup added",
                        "at": "20:06",
                        "note": "Assigned by the platform to a priority order",
                    },
                    {"event": "Delivered", "at": "20:41"},
                ],
                "responsibility": [
                    {
                        "party": "Restaurant",
                        "issue": "Late preparation",
                        "assessment": "Main cause of the delay",
                        "confidence": 0.88,
                    },
                    {
                        "party": "Platform",
                        "issue": "Added a second pickup to a priority order",
                        "assessment": "Added to the delay",
                        "confidence": 0.74,
                    },
                    {
                        "party": "Restaurant or courier",
                        "issue": "Soup spill",
                        "assessment": "Undetermined",
                        "confidence": 0.41,
                        "why": "Lid type unknown; no photo of the bag",
                    },
                ],
                "remedies": [
                    {
                        "rule": "Priority fee refunded when delivery is more than 20 min late",
                        "amount": "S$2.00",
                        "status": "automatic",
                    },
                    {
                        "rule": "Spilled items refunded with a photo within 24 hours",
                        "amount": "Up to S$25.40",
                        "status": "needs_photo",
                    },
                    {
                        "rule": "Delivery fee refunded when the platform caused the delay",
                        "amount": "S$3.99",
                        "status": "agent_review",
                    },
                ],
                "evidence_deadline": "Photos accepted until 20:41 tomorrow",
            },
            _action("claim.submit_with_photo", "Add photo and submit claim"),
        ),
    ]


def _knowledge_scenarios() -> list[WidgetScenarioEntry]:
    """Knowledge-base answers with mixed sources, conflicts, and gaps."""

    return [
        _scenario(
            "knowledge-policy-answer",
            "Policy answer with sources",
            "knowledge",
            "Answer a policy question with its conditions and the sources that support each one.",
            {
                "title": "S$320 per night in Tokyo, with a conference exception",
                "summary": (
                    "Tokyo is a Tier 1 city. A conference hotel above the limit is allowed when it is in the "
                    "event's hotel block and approved before booking."
                ),
                "answer_confidence": 0.86,
                "interpreted_question": {
                    "city": "Tokyo",
                    "trip_type": "Business travel",
                    "employee_grade": "Not provided; assumed G5-G7",
                },
                "conditions": [
                    {
                        "text": "The nightly limit includes taxes and fees but not breakfast.",
                        "source_id": "src_policy",
                    },
                    {"text": "Grades G8 and above may book up to S$420.", "source_id": "src_policy"},
                    {
                        "text": "The conference exception needs manager approval in Concur before booking.",
                        "source_id": "src_faq",
                    },
                ],
                "sources": [
                    {
                        "source_id": "src_policy",
                        "document": "Global Travel & Expense Policy",
                        "section": "4.2 Accommodation limits",
                        "version": "v12",
                        "updated": "2026-07-01",
                        "excerpt": (
                            "Tier 1 cities (including Tokyo, London, New York): up to SGD 320 per night inclusive "
                            "of taxes and fees. Employees at G8 and above: up to SGD 420."
                        ),
                        "retrieval_score": 0.91,
                    },
                    {
                        "source_id": "src_faq",
                        "document": "Travel FAQ",
                        "section": "Conferences",
                        "version": None,
                        "updated": "2026-03-14",
                        "excerpt": (
                            "If the organiser's hotel block is above your limit, you may book it with manager "
                            "pre-approval."
                        ),
                        "retrieval_score": 0.84,
                    },
                    {
                        "source_id": "src_archived",
                        "document": "APAC Travel Guidelines 2024",
                        "section": "Japan",
                        "version": "archived",
                        "updated": "2024-02-10",
                        "excerpt": "Tokyo: SGD 280 per night.",
                        "retrieval_score": 0.77,
                        "superseded_by": "src_policy",
                    },
                ],
                "related_questions": ["Per diem for Japan", "Booking through the corporate travel agent"],
            },
        ),
        _scenario(
            "knowledge-migration-synthesis",
            "Migration guidance",
            "knowledge",
            "Combine several documents into stages, risks, and differences without hiding gaps.",
            {
                "title": "Plan the move in four stages; two things need manual work",
                "summary": (
                    "Based on 5 documents. Pages move automatically, but API v1 automations and guest access "
                    "need manual work."
                ),
                "documents": [
                    {"doc_id": "D1", "title": "Spaces migration guide", "updated": "2026-08-28"},
                    {"doc_id": "D2", "title": "Spaces admin FAQ", "updated": "2026-09-02"},
                    {"doc_id": "D3", "title": "Legacy Workspaces end-of-life notice", "updated": "2026-06-10"},
                    {"doc_id": "D4", "title": "Automation API v1 deprecation", "updated": "2026-05-22"},
                    {
                        "doc_id": "D5",
                        "title": "Community thread: migration issues",
                        "updated": "2026-09-11",
                        "trust": "community",
                    },
                ],
                "stages": [
                    {
                        "stage": "Prepare",
                        "task": "Export the guest list and find every automation that uses API v1",
                        "sources": ["D1", "D4"],
                        "estimate": "1 day",
                    },
                    {
                        "stage": "Dry run",
                        "task": "Migrate one small workspace and compare page counts",
                        "sources": ["D1"],
                        "estimate": "2 hours",
                    },
                    {
                        "stage": "Migrate",
                        "task": "Migrate each workspace outside working hours; pages are read-only during the run",
                        "sources": ["D1", "D2"],
                        "estimate": "10-40 min per workspace",
                    },
                    {
                        "stage": "Clean up",
                        "task": "Re-invite guests, rebuild automations on API v2, then archive the legacy workspace",
                        "sources": ["D2", "D4"],
                        "estimate": "Depends on the number of automations",
                    },
                ],
                "risks": [
                    {
                        "risk": "API v1 automations stop working after migration",
                        "severity": "high",
                        "sources": ["D4"],
                    },
                    {"risk": "Guests lose access and must be invited again", "severity": "medium", "sources": ["D2"]},
                    {
                        "risk": "Embedded spreadsheets over 50 MB become links",
                        "severity": "low",
                        "sources": ["D5"],
                        "note": "Reported by users; not confirmed in official documents",
                    },
                ],
                "differences": [
                    {"area": "Permissions", "legacy": "Per page", "spaces": "Per space, with page overrides"},
                    {"area": "Search", "legacy": "Current workspace only", "spaces": "All spaces you can access"},
                    {"area": "Page history", "legacy": "90 days", "spaces": "1 year on the Team plan"},
                ],
                "deadline": {
                    "text": "Legacy Workspaces become read-only on 31 January 2027",
                    "source": "D3",
                },
                "gaps": ["No document says whether comments keep their original timestamps"],
            },
        ),
        _scenario(
            "knowledge-troubleshooting",
            "Troubleshooting diagnosis",
            "knowledge",
            "Rank likely causes from logs and documentation, with a check and fix for each.",
            {
                "title": "Most likely an expired storage credential",
                "summary": (
                    "Three causes match the errors. Check them in order; the first one also explains why the "
                    "failures started on Friday."
                ),
                "observed": {
                    "job": "nightly-customers-csv",
                    "destination": "s3://acme-exports/crm/",
                    "first_failure": "2026-09-12T02:00:00+08:00",
                    "failed_runs": 5,
                    "error_samples": [
                        "AccessDenied: The security token included in the request is expired",
                        "AccessDenied: The security token included in the request is expired",
                        "Timeout after 900s while writing part 14",
                    ],
                    "rows_in_last_success": 1284420,
                },
                "candidates": [
                    {
                        "cause": "Storage credential expired",
                        "likelihood": "high",
                        "why": (
                            "4 of 5 failures report an expired token, and the integration key was created on "
                            "12 Mar with a 6-month expiry."
                        ),
                        "check": "Settings → Integrations → S3 → Key status",
                        "fix": "Rotate the access key and run the job again",
                        "doc": "KB-EXP-044",
                    },
                    {
                        "cause": "Export too large for the time limit",
                        "likelihood": "medium",
                        "why": "Rows grew 18% last week, and one run timed out on part 14.",
                        "check": "Compare the last successful file size with the 5 GB single-run limit",
                        "fix": "Split the export by region or switch to incremental export",
                        "doc": "KB-EXP-019",
                    },
                    {
                        "cause": "Bucket policy changed",
                        "likelihood": "low",
                        "why": "This also causes AccessDenied, but the message would not mention an expired token.",
                        "check": "Ask your cloud admin whether the bucket policy changed on 11-12 Sep",
                        "fix": "Restore the PutObject permission for the export role",
                        "doc": "KB-EXP-051",
                    },
                ],
                "not_explained": "Why the timeout happened on only one night",
                "related_incidents": [
                    {
                        "id": "STATUS-0913",
                        "title": "Export queue delays in ap-southeast-1",
                        "status": "resolved",
                        "relevance": "low",
                    }
                ],
            },
            _action("support.issue.resolved", "It's fixed"),
            _action("support.issue.escalate", "Still failing, contact support"),
        ),
        _scenario(
            "knowledge-document-search",
            "Document search results",
            "knowledge",
            "Present many mixed documents so the user can find the right ones and notice disagreements.",
            {
                "title": "37 matches; 2 documents disagree on log retention",
                "summary": (
                    "The policy and the DPA agree on 24 months for account data. Application logs are 13 months "
                    "in the engineering standard but 6 months in the 2025 audit response."
                ),
                "query": {
                    "text": "customer data retention",
                    "filters": ["Legal & Compliance", "Engineering"],
                    "total_hits": 37,
                    "shown": 8,
                },
                "items": [
                    {
                        "id": "doc_retention_policy",
                        "title": "Data Retention Policy",
                        "meta": "Policy · v4 · updated 2 Jul 2026",
                        "type": "Policy",
                        "owner": "Legal",
                        "snippet": "Customer account data is retained for 24 months after the contract ends.",
                        "relevance": 0.95,
                    },
                    {
                        "id": "doc_dpa_template",
                        "title": "Data Processing Addendum (template)",
                        "meta": "Contract · updated 18 May 2026",
                        "type": "Contract",
                        "owner": "Legal",
                        "snippet": "Processor shall delete or return Personal Data within 24 months.",
                        "relevance": 0.9,
                    },
                    {
                        "id": "doc_logging_standard",
                        "title": "Logging and Retention Standard",
                        "meta": "Engineering standard · updated 30 Aug 2026",
                        "type": "Standard",
                        "owner": "Platform",
                        "snippet": "Application logs containing user identifiers: 13 months.",
                        "relevance": 0.88,
                    },
                    {
                        "id": "doc_soc2_response_2025",
                        "title": "SOC 2 audit response 2025",
                        "meta": "Audit · archived · 11 Nov 2025",
                        "type": "Audit",
                        "owner": "Security",
                        "snippet": "Logs are retained for 6 months.",
                        "relevance": 0.83,
                        "warning": "May be outdated",
                    },
                    {
                        "id": "doc_backup_runbook",
                        "title": "Backup and Restore Runbook",
                        "meta": "Runbook · updated 4 Sep 2026",
                        "type": "Runbook",
                        "owner": "SRE",
                        "snippet": "Encrypted backups are kept 35 days; deleted records remain until backups expire.",
                        "relevance": 0.79,
                    },
                    {
                        "id": "doc_deletion_process",
                        "title": "Customer deletion request process",
                        "meta": "Process · updated 22 Jun 2026",
                        "type": "Process",
                        "owner": "Support Ops",
                        "snippet": "Deletion requests are completed within 30 days.",
                        "relevance": 0.76,
                    },
                    {
                        "id": "doc_analytics_thread",
                        "title": "#compliance: retention for analytics events",
                        "meta": "Discussion · 3 Sep 2026",
                        "type": "Discussion",
                        "owner": None,
                        "snippet": "Proposal to keep raw analytics events for 90 days; not approved yet.",
                        "relevance": 0.64,
                        "warning": "Not an approved decision",
                    },
                    {
                        "id": "doc_processing_register",
                        "title": "Record of Processing Activities",
                        "meta": "Register · updated 12 Aug 2026",
                        "type": "Register",
                        "owner": "DPO",
                        "snippet": "The retention column is still blank for 3 activities.",
                        "relevance": 0.61,
                    },
                ],
                "conflicts": [
                    {
                        "topic": "Application log retention",
                        "values": [
                            {"doc_id": "doc_logging_standard", "value": "13 months"},
                            {"doc_id": "doc_soc2_response_2025", "value": "6 months"},
                        ],
                    }
                ],
                "hidden_by_permissions": 4,
            },
            _item_action("docs.open", "Open document"),
        ),
        _scenario(
            "knowledge-uncertain-answer",
            "Uncertain answer",
            "knowledge",
            "Show a partial answer honestly: what is likely, what conflicts, and what is still missing.",
            {
                "title": "No reliable answer yet for an 8-month stay",
                "summary": (
                    "The wellness allowance probably continues. Medical cover is unclear: two documents set "
                    "different limits for time abroad, and your employing entity matters."
                ),
                "answer_confidence": 0.38,
                "findings": [
                    {
                        "topic": "Wellness allowance",
                        "answer": "Likely yes",
                        "confidence": 0.72,
                        "basis": "The allowance is paid through payroll regardless of work location.",
                        "source": "Benefits Guide 2026 · p.14",
                    },
                    {
                        "topic": "Medical plan",
                        "answer": "Unclear",
                        "confidence": 0.31,
                        "basis": "Two documents set different limits for time abroad.",
                        "source": None,
                    },
                ],
                "conflicts": [
                    {
                        "about": "Longest time abroad with medical cover",
                        "claims": [
                            {
                                "source": "Group medical policy schedule (insurer, 2025)",
                                "says": "Overseas cover for stays of up to 90 consecutive days",
                            },
                            {
                                "source": "Remote Work Abroad policy (internal, Jun 2026)",
                                "says": "Approved remote work abroad of up to 12 months keeps all benefits",
                            },
                        ],
                        "note": (
                            "The insurer's schedule is the contract. The internal policy may rely on a top-up "
                            "that is not in the documents found."
                        ),
                    }
                ],
                "missing_information": [
                    {
                        "what": "Your employing entity (Singapore or the Portugal branch)",
                        "why": "Portugal branch employees use a different medical plan",
                    },
                    {
                        "what": "Whether your remote work request is approved",
                        "why": "The 12-month rule applies only after approval",
                    },
                ],
                "searched": {
                    "collections": ["People policies", "Benefits", "Insurance contracts"],
                    "documents_read": 11,
                    "most_recent": "2026-06-30",
                },
            },
            optional_actions=(_action("people.expert.ask", "Ask the People team"),),
        ),
    ]


__all__ = ["list_widget_scenarios"]
