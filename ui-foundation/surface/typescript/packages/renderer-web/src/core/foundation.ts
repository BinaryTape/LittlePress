import { calculationSpec } from "../controls/calculations.generated.ts";

/** DOM-free A2UI state, binding, local-artifact, and layout runtime. */
export * from "./messages.ts";
export * from "./pointer.ts";
export * from "./binding.ts";
export * from "./state.ts";
export * from "./bundle.ts";
export * from "../answer/surfaceStream.ts";
export * from "../page/pageFormat.ts";
export * from "../controls/inputValidation.ts";
export * from "../controls/fieldValidation.ts";
export * from "../page/layoutGeometry.ts";
export * from "./catalog.ts";
export * from "./theme.ts";
export * from "./lucideIcons.ts";

export const rendererVersion = "1.1.0";
/**
 * Advertise only semantics implemented by this installed Web renderer. `list-row-thumbnail`:
 * composed list rows draw side by side; `list-row-tap`: a composed row can be one button
 * (`docs/architecture/renderer-visual-contract.md`).
 */
export const rendererCapabilities: readonly string[] = Object.freeze([calculationSpec.capability, "list-row-thumbnail", "list-row-tap"]);
