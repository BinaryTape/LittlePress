/**
 * RFC 6901 JSON Pointer helpers.
 *
 * A2UI binds data with the same pointers the LittlePress artifact already used
 * (`/data/episode/title`), and `updateDataModel` addresses partial updates the
 * same way. Writes are immutable: only the containers on the touched path are
 * cloned, so React can compare by reference and re-render one branch.
 */

export type PointerSegments = string[];

function unescapeSegment(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** `""` is the whole document; anything not starting with `/` is not a pointer. */
export function parsePointer(pointer: string): PointerSegments | null {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) return null;
  return pointer.slice(1).split("/").map(unescapeSegment);
}

export function joinPointer(base: string, suffix: string | number): string {
  const escaped = String(suffix).replace(/~/g, "~0").replace(/\//g, "~1");
  return `${base}/${escaped}`;
}

function readSegment(container: unknown, segment: string): unknown {
  if (Array.isArray(container)) {
    if (!/^\d+$/.test(segment)) return undefined;
    return container[Number(segment)];
  }
  if (typeof container === "object" && container !== null) {
    return (container as Record<string, unknown>)[segment];
  }
  return undefined;
}

export function readPointer(root: unknown, pointer: string): unknown {
  const segments = parsePointer(pointer);
  if (segments === null) return undefined;
  let cursor: unknown = root;
  for (const segment of segments) {
    if (cursor === undefined || cursor === null) return undefined;
    cursor = readSegment(cursor, segment);
  }
  return cursor;
}

function cloneContainer(container: unknown, nextSegment: string | undefined): unknown {
  if (Array.isArray(container)) return [...container];
  if (typeof container === "object" && container !== null) return { ...(container as Record<string, unknown>) };
  // Missing intermediate container: a numeric next segment implies an array.
  return nextSegment !== undefined && /^\d+$/.test(nextSegment) ? [] : {};
}

function assign(container: unknown, segment: string, value: unknown): void {
  if (Array.isArray(container)) {
    container[segment === "-" ? container.length : Number(segment)] = value;
    return;
  }
  (container as Record<string, unknown>)[segment] = value;
}

function remove(container: unknown, segment: string): void {
  if (Array.isArray(container)) {
    const index = Number(segment);
    if (Number.isInteger(index) && index >= 0 && index < container.length) container.splice(index, 1);
    return;
  }
  if (typeof container === "object" && container !== null) {
    delete (container as Record<string, unknown>)[segment];
  }
}

type WriteMode = "set" | "delete";

function writeInternal(root: unknown, pointer: string, value: unknown, mode: WriteMode): unknown {
  const segments = parsePointer(pointer);
  if (segments === null) return root;
  if (segments.length === 0) return mode === "set" ? value : undefined;

  const nextRoot = cloneContainer(root, segments[0]);
  let cursor: unknown = nextRoot;

  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    const child = readSegment(cursor, segment);
    const clonedChild = cloneContainer(child, segments[index + 1]);
    assign(cursor, segment, clonedChild);
    cursor = clonedChild;
  }

  const lastSegment = segments[segments.length - 1];
  if (mode === "set") {
    assign(cursor, lastSegment, value);
  } else {
    remove(cursor, lastSegment);
  }
  return nextRoot;
}

/** Immutable set. Missing intermediate containers are created. */
export function writePointer(root: unknown, pointer: string, value: unknown): unknown {
  return writeInternal(root, pointer, value, "set");
}

/** Immutable delete used by current v1 when updateDataModel.value is null. */
export function deletePointer(root: unknown, pointer: string): unknown {
  return writeInternal(root, pointer, undefined, "delete");
}
