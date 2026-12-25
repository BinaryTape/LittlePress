/**
 * The shapes the Atlas Lab HTTP API returns (catalog/server/server.mjs). Records come from the
 * business sources, so only the fields the browsing pages read are named here.
 */

/** Text in both interface languages, or plain text that is the same in both. */
export type Localized = string | { zh?: string; en?: string };

export type NavigationGroup = { id: string; label: Localized };

/** A browse entry: All, or a business (Chat Widget, Report) with the components it can generate. */
export type NavigationDestination = {
  id: string;
  label: Localized;
  group?: string | null;
  componentRefs?: string[];
};

export type ComponentType = { id: string; label: Localized };

export type Navigation = {
  groups: NavigationGroup[];
  destinations: NavigationDestination[];
  componentTypes: ComponentType[];
};

/** A scenario cluster from lab/navigation.json. */
export type Cluster = { key: string; label: Localized };

/** One JSON Schema node, as far as the pages read it. */
export type Schema = {
  type?: string | string[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  $ref?: string;
  $littlepressAtlasRef?: string;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  additionalProperties?: boolean | Schema;
};

/** An Atlas component's private contract: its properties and the data shapes it binds. */
export type Contract = {
  properties?: Record<string, Schema>;
  required?: string[];
  dataShapes?: Record<string, Schema>;
};

export type BilingualText = { zh: string; en: string };

/** The reference page text an author wrote for a component (`docs` in the business source). */
export type ComponentDocs = {
  usage?: { components: unknown; data?: unknown };
  props?: Record<string, BilingualText & { default?: unknown }>;
  limits?: BilingualText[];
};

export type Demo = {
  title?: string;
  titleEn?: string;
  note?: string;
  noteEn?: string;
  html: string;
  previewHtml?: string;
};

export type ComponentRecord = {
  id: string;
  name: string;
  cn?: string;
  family?: string;
  cluster?: string;
  componentType?: string;
  role?: string;
  desc?: string;
  descEn?: string;
  platforms?: string[];
  demos?: Demo[];
  contract?: Contract;
  foundationSchema?: Schema;
  docs?: ComponentDocs;
  /** `false` on a component generation never produces; every reader is sent all components. */
  used?: false;
  /** Set on a component nothing new should use. No compiler emits it; renderers still draw it. */
  deprecated?: true;
};

export type Bootstrap = {
  schemaVersion: string;
  components: ComponentRecord[];
  clusters: Cluster[];
  navigation: Navigation;
};
