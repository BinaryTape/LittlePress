export { mountAegis } from "./web/mount.js";
export { prewarmAegisRuntime, releasePrewarmedAegisRuntime } from "./web/assets.js";
export {
  inspectHostImage, inspectExportPng, sanitizeExportPngFilename, HOST_IMAGE_KEY_RE,
  type VerifiedHostImage,
} from "./web/images.js";
export type {
  MountAegisOptions, PrewarmAegisRuntimeOptions, PrewarmAegisRuntimeResult, AegisActionRegistration, AegisEnvironment, AegisUiAppearance, AegisConfirmation, AegisConfirmationRequest, AegisConsequence, AegisHandle,
  AegisPolicy, AegisSavedImage, AegisStateBinding, AegisStatus,
} from "./web/types.js";
