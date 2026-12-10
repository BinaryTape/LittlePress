/** Same rule as the contract's `HOST_COMPONENT_NAME_PATTERN`. */
export const hostComponentNamePattern = /^host:[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$/;

/** True for a name in the Host namespace (`host:...`), registered or not. */
export function isHostComponentName(name: string): boolean {
  return name.startsWith("host:");
}
