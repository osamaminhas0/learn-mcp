import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { callSample, FIRST_CALL } from "./sample";

// `npm run preview`: a tiny stand-in for a chat app, to look at the widgets in a
// browser while building them. It loads the built widget page into a sandboxed
// iframe and speaks the same MCP Apps protocol a real host does (AppBridge from
// the SDK), answering tool calls with SAMPLE data (preview/sample.ts), never
// with a real company's. The real thing is tested in Claude and ChatGPT.
//   ?widget=sales-dashboard|orders-table|sales-chart|task-status   ?theme=light|dark   ?panels=a,b

const params = new URLSearchParams(location.search);
const widget = (params.get("widget") ?? "sales-dashboard") as keyof typeof FIRST_CALL;
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.body.dataset.theme = theme;

const links = document.getElementById("links")!;
for (const w of Object.keys(FIRST_CALL)) for (const t of ["light", "dark"]) {
  const a = document.createElement("a");
  a.href = `?widget=${w}&theme=${t}`;
  a.textContent = `${w} (${t})`;
  links.append(a, " ");
}
const log = (text: string) => (document.getElementById("log")!.textContent += `${new Date().toLocaleTimeString()} ${text}\n`);

const iframe = document.getElementById("app") as HTMLIFrameElement;
const bridge = new AppBridge(
  null,
  { name: "Stockroom preview host", version: "1.0.0" },
  { serverTools: {}, openLinks: {}, downloadFile: {}, updateModelContext: { text: {} }, message: { text: {} } },
  { hostContext: { theme, displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"], platform: "web" } },
);
bridge.oncalltool = async (p) => {
  log(`tool call ${p.name} ${JSON.stringify(p.arguments)}`);
  return callSample(p.name, (p.arguments ?? {}) as Record<string, unknown>);
};
bridge.onupdatemodelcontext = async (p) => (log(`model context: ${JSON.stringify(p.content)}`), {});
bridge.onmessage = async (p) => (log(`chat message: ${JSON.stringify(p.content)}`), {});
bridge.ondownloadfile = async (p) => (log(`download: ${JSON.stringify(p.contents).slice(0, 300)}`), {});
bridge.onrequestdisplaymode = async (p) => {
  log(`display mode ${p.mode}`);
  document.querySelector("main")!.style.maxWidth = p.mode === "fullscreen" ? "100%" : "980px";
  return { mode: p.mode };
};
bridge.onsizechange = ({ height }) => {
  if (height) iframe.style.height = `${Math.ceil(height) + 4}px`;
};
bridge.oninitialized = async () => {
  const first = FIRST_CALL[widget];
  // ?panels=imports,reports overrides the dashboard's first panels, to look at each one.
  const args: Record<string, unknown> = { ...first.args, ...(params.get("panels") ? { panels: params.get("panels")!.split(",") } : {}) };
  await bridge.sendToolInput({ arguments: args });
  await bridge.sendToolResult(await callSample(first.tool, args));
};

const html = await (await fetch(`/dist/widgets/${widget}/index.html`)).text();
await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
iframe.srcdoc = html;
