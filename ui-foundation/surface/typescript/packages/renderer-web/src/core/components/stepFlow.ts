/*
 * Step states for BenefitList_StepFlow (S26), free of React so the tests import it
 * directly. Compose (`StepFields.state`) and SwiftUI (`stepFlowState`) apply the same rule.
 */

/**
 * The state a step is drawn with. The renderers draw `done`, `current`, `pending` and
 * `error`; any other value keeps the plain marker. Until 2026-09-23 the component
 * description called a step not yet started `upcoming` while every renderer read
 * `pending`, so a hand-written surface may still carry `upcoming`: it is read as `pending`.
 */
export function stepFlowState(raw: string | null): string | null {
  return raw === "upcoming" ? "pending" : raw;
}
