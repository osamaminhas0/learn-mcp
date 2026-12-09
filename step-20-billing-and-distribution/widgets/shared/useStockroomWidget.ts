import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import { useEffect, useState } from "react";

// The one place every widget connects to the host, with the standard MCP Apps
// API only (no window.openai, nothing Claude-only), so the same widget works in
// Claude and ChatGPT. It returns the tool's structured result, which the host
// sends after the tool runs; the widget never fetches data on its own, because
// the iframe's sandbox blocks network calls. Further data comes through
// app.callServerTool, which the host forwards to OUR server with the user's own
// connection, so it stays inside the user's company like any other call.

export interface WidgetState<T> {
  app: App | null;
  /** The tool's structuredContent, once the host has sent it. */
  data: T | null;
  /** The tool's own error text (isError results), or a connection failure. */
  error: string | null;
  /** The arguments the model called the tool with (for "load more" with the same filters). */
  input: Record<string, unknown>;
}

/** First text block of a tool result, for error messages. */
export function resultText(result: { content?: { type: string; text?: string }[] }): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "";
}

export function useStockroomWidget<T>(name: string): WidgetState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState<Record<string, unknown>>({});
  const { app, error: connectError } = useApp({
    appInfo: { name: `stockroom-${name}`, version: "1.0.0" },
    capabilities: {},
    // Handlers go on before connecting, so the first result isn't missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (result) => {
        if (result.isError) {
          setError(resultText(result) || "The tool failed.");
          return;
        }
        setError(null);
        setData((result.structuredContent ?? null) as T | null);
      };
    },
  });

  // The host's colours, fonts and radii as CSS variables, kept in step when the
  // user switches between light and dark.
  useHostStyles(app, app?.getHostContext());

  // Keep clear of notches and the chat composer on phones, and (step 19) tell the
  // stylesheet whether the host is light or dark, so the Stockroom accents match.
  // The host may switch theme while the widget is open, so listen for changes.
  useEffect(() => {
    if (!app) return;
    const apply = () => {
      const context = app.getHostContext();
      const insets = context?.safeAreaInsets;
      if (insets) document.body.style.padding = `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px`;
      if (context?.theme) document.documentElement.dataset.theme = context.theme;
    };
    apply();
    app.addEventListener("hostcontextchanged", apply);
    return () => app.removeEventListener("hostcontextchanged", apply);
  }, [app]);

  return { app, data, input, error: error ?? (connectError ? "Couldn't connect to the chat app." : null) };
}

/** Money as the company reports it: whole rupees with thousands separators. */
export const money = (n: number) => `PKR ${Math.round(n).toLocaleString("en-PK")}`;
