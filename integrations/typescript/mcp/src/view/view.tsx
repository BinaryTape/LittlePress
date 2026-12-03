// The ui:// view: receives the compiled SurfaceArtifact from the tool result and draws it with the
// LittlePress Web renderer. Host theme and style variables map to the renderer's appearance API.
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { checkTheme, createSurfaceStream, refusesTheme, themePresets, type SurfaceStream, type Theme } from "@littlepress/web";
import { A2uiSurface, LittlePressAppearance, type A2uiActionHandler, type ActionOutcome } from "@littlepress/web/react";
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { ARTIFACT_META_KEY } from "../card-meta.js";

/** The package version, set by the build; `dev` when running from source. */
declare const __LITTLEPRESS_MCP_VERSION__: string | undefined;
const VERSION = typeof __LITTLEPRESS_MCP_VERSION__ === "string" ? __LITTLEPRESS_MCP_VERSION__ : "dev";

type Card =
  | { kind: "waiting" }
  | { kind: "artifact"; stream: SurfaceStream; key: string }
  | { kind: "text"; text: string };

const app = new App({ name: "LittlePress card", version: VERSION }, {}, { autoResize: true });

/** Plain text for a card that did not compile: the Markdown with its tags removed. */
function plainText(mdx: string): string {
  return mdx.replace(/<\/?[A-Za-z][^>]*>/gu, "").replace(/\n{3,}/gu, "\n\n").trim();
}

/** A host colour (any CSS colour, including `light-dark()`) resolved to hex for one colour scheme. */
function resolveColour(variable: string, scheme: "light" | "dark"): string | undefined {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  if (!raw) return undefined;
  const probe = document.createElement("span");
  probe.style.colorScheme = scheme;
  probe.style.color = raw;
  if (!probe.style.color) return undefined;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  const match = /^rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?\)$/u.exec(value);
  if (!match) return undefined;
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0").toUpperCase();
  const alpha = match[4] === undefined ? "" : hex(Number(match[4]) * 255);
  return `#${hex(+match[1])}${hex(+match[2])}${hex(+match[3])}${alpha === "FF" ? "" : alpha}`;
}

const COLOUR_MAP = {
  background: "--color-background-primary",
  surface: "--color-background-primary",
  surfaceVariant: "--color-background-secondary",
  text: "--color-text-primary",
  textVariant: "--color-text-secondary",
  outline: "--color-border-primary",
  info: "--color-text-info",
  danger: "--color-text-danger",
  positive: "--color-text-success",
  warning: "--color-text-warning",
} as const;

/**
 * The neutral preset with the colours and font the host provides. A mapped theme the renderer
 * refuses (for example, too little contrast) is dropped for the preset, and the reasons are logged.
 */
function hostTheme(): Theme {
  const base = themePresets.neutral as Theme;
  const theme: Theme = structuredClone(base);
  let changed = false;
  for (const scheme of ["light", "dark"] as const) {
    for (const [name, variable] of Object.entries(COLOUR_MAP)) {
      const value = resolveColour(variable, scheme);
      if (value) {
        (theme[scheme].color as Record<string, string>)[name] = value;
        changed = true;
      }
    }
  }
  const family = getComputedStyle(document.documentElement).getPropertyValue("--font-sans").split(",")[0]?.trim().replace(/^["']|["']$/gu, "");
  if (family && !/^(system-ui|sans-serif|-apple-system|ui-sans-serif)$/u.test(family)) {
    theme.font = { ...theme.font, text: { name: family, generic: "sans-serif" }, display: { name: family, generic: "sans-serif" } };
    changed = true;
  }
  if (!changed) return base;
  // Keep every host colour the renderer accepts: a refused one (for example, too little contrast
  // against its background) goes back to the preset value, and the theme is checked again.
  for (let pass = 0; pass < 3; pass += 1) {
    const problems = checkTheme(theme).filter(refusesTheme);
    if (!problems.length) return theme;
    for (const problem of problems) {
      const [scheme, group, name] = problem.path.split(".");
      if ((scheme === "light" || scheme === "dark") && group === "color" && name) {
        (theme[scheme].color as Record<string, string>)[name] = (base[scheme].color as Record<string, string>)[name];
      }
    }
  }
  if (checkTheme(theme).some(refusesTheme)) {
    console.warn("LittlePress: host style variables do not make a valid theme; using the neutral preset.");
    return base;
  }
  return theme;
}

/** Follow-up questions being sent; a repeat tap on the same one is ignored until the host answers. */
const sending = new Set<string>();

// The renderer's outcome contract needs a message on success. The host already shows the sent
// question or the opened link, so success text is announced to screen readers only (view CSS).
const actions: A2uiActionHandler = {
  // What a click means belongs to the host: follow-ups become a user message, links an open-link request.
  canHandle: (action) =>
    (action.kind === "event" && action.name === "followUp") || (action.kind === "functionCall" && action.name === "openUrl"),
  async execute({ action }): Promise<ActionOutcome> {
    if (action.name === "followUp") {
      const query = typeof action.payload.query === "string" ? action.payload.query.trim() : "";
      if (!query) return { status: "failed", code: "invalid_payload", message: "The follow-up has no question.", retryable: false };
      if (sending.has(query)) return { status: "cancelled" };
      sending.add(query);
      try {
        const { isError } = await app.sendMessage({ role: "user", content: [{ type: "text", text: query }] });
        return isError
          ? { status: "failed", code: "host_refused", message: "The host did not send the question.", retryable: true }
          : { status: "succeeded", message: "Question sent." };
      } finally {
        sending.delete(query);
      }
    }
    const url = typeof action.payload.url === "string" ? action.payload.url : "";
    const { isError } = await app.openLink({ url });
    return isError
      ? { status: "failed", code: "host_refused", message: "The host did not open the link.", retryable: false }
      : { status: "succeeded", message: "Link opened." };
  },
};

function View() {
  const [card, setCard] = useState<Card>({ kind: "waiting" });
  const [context, setContext] = useState<McpUiHostContext | undefined>();
  const [theme, setTheme] = useState<Theme>(themePresets.neutral as Theme);

  useEffect(() => {
    let input = "";
    app.ontoolinput = ({ arguments: args }) => {
      input = typeof args?.mdx === "string" ? args.mdx : "";
    };
    app.ontoolresult = (result) => {
      const artifact = (result._meta as Record<string, unknown> | undefined)?.[ARTIFACT_META_KEY];
      if (artifact && typeof artifact === "object") {
        const stream = createSurfaceStream();
        if (stream.snapshot(artifact as never).status === "applied") {
          setCard({ kind: "artifact", stream, key: String((artifact as { artifact_id?: string }).artifact_id) });
          return;
        }
      }
      const text = result.content?.find((item) => item.type === "text");
      setCard({ kind: "text", text: plainText(input) || (text && "text" in text ? String(text.text) : "") });
    };
    app.onhostcontextchanged = (change) => setContext((previous) => ({ ...previous, ...change }));
    app.onerror = console.error;
    void app.connect().then(() => setContext(app.getHostContext()));
  }, []);

  useEffect(() => {
    if (context?.theme) applyDocumentTheme(context.theme);
    if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
    setTheme(hostTheme());
  }, [context?.theme, context?.styles]);

  const colorMode = context?.theme ?? "system";
  const body = useMemo(() => {
    if (card.kind === "waiting") return null;
    if (card.kind === "text") return <div className="lp-mcp-text">{card.text}</div>;
    return <A2uiSurface key={card.key} stream={card.stream} actionHandler={actions} />;
  }, [card]);

  return (
    <LittlePressAppearance theme={theme} colorMode={colorMode}>
      {body}
    </LittlePressAppearance>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><View /></StrictMode>);
