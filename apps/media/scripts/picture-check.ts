// Real-browser check of the picture engine (src/graphics): builds one small page with the real engine and serves it for 30 minutes.
//   bun apps/media/scripts/picture-check.ts --out <folder> [--phone] [--port 5176]
// Open the address it prints and press the button. The pictures and report.json arrive in <folder>/results. It answers this computer only, or with
// --phone also other devices on the local network. It takes nothing but the result files named in picture-check/names.ts.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";
import { contentSecurityPolicy } from "../headers.ts";
import { REPORT_NAME, RESULT_NAMES } from "./picture-check/names.ts";

const LIFETIME_MS = 30 * 60 * 1000;
const MAX_PICTURE_BYTES = 12_000_000;
const MAX_REPORT_BYTES = 100_000;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".png": "image/png",
};

const { values } = parseArgs({ options: { out: { type: "string" }, phone: { type: "boolean", default: false }, port: { type: "string", default: "5176" } } });
const port = Number(values.port);
if (!values.out) throw new Error("Say where the results go: --out <folder>");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("--port needs a whole number from 1024 to 65535.");
const out = resolve(values.out), site = join(out, "site"), results = join(out, "results");

await build({
  configFile: false,
  root: fileURLToPath(new URL("./picture-check", import.meta.url)),
  publicDir: fileURLToPath(new URL("../public", import.meta.url)),
  build: { outDir: site, emptyOutDir: true, modulePreload: { polyfill: false } },
  logLevel: "warn",
});
mkdirSync(results, { recursive: true });

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
/** Everything that can be asked for, read once: a request never becomes a path on the disk. */
const files = new Map(walk(site).filter(file => extname(file) in TYPES).map(file => [`/${relative(site, file).split(sep).join("/")}`, { type: TYPES[extname(file)], body: readFileSync(file) }]));
const page = files.get("/index.html");
if (!page) throw new Error("The page was not built.");
files.set("/", page);

const baseHeaders = {
  // The app's own policy, with the placeholder address that CI builds with.
  "Content-Security-Policy": contentSecurityPolicy({ convexUrl: "https://placeholder.convex.cloud" }),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

/** Private IPv4 ranges (10/8, 172.16/12, 192.168/16) and loopback, also written as IPv6. */
function isLocalAddress(address: string | undefined): boolean {
  if (address === "::1") return true;
  const match = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address ?? "");
  if (!match) return false;
  const a = Number(match[1]), b = Number(match[2]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function reply(response: ServerResponse, status: number, type: string, body: Buffer | string): void {
  response.writeHead(status, { ...baseHeaders, "Content-Type": type });
  response.end(body);
}
const say = (response: ServerResponse, status: number, text: string) => reply(response, status, "text/plain; charset=utf-8", `${text}\n`);

function takeResult(request: IncomingMessage, response: ServerResponse, name: string): void {
  // Another web page open on the same device must not be able to send files here.
  if (request.headers.origin !== `http://${request.headers.host}`) return say(response, 403, "Only the check page can send results.");
  const limit = name === REPORT_NAME ? MAX_REPORT_BYTES : MAX_PICTURE_BYTES;
  const parts: Buffer[] = [];
  let size = 0;
  request.on("data", (part: Buffer) => {
    size += part.length;
    if (size > limit) { say(response, 413, "Too large."); request.destroy(); } else parts.push(part);
  });
  request.on("end", () => {
    if (size > limit) return;
    writeFileSync(join(results, name), Buffer.concat(parts));
    say(response, 200, "Saved.");
    if (name === REPORT_NAME) console.log(`The report arrived: ${join(results, name)}`);
  });
}

const server = createServer((request, response) => {
  if (!isLocalAddress(request.socket.remoteAddress)) return say(response, 403, "Local network only.");
  const path = (request.url ?? "/").split("?")[0];
  if (request.method === "POST") {
    const name = RESULT_NAMES.find(known => path === `/results/${known}`);
    return name ? takeResult(request, response, name) : say(response, 404, "Not found.");
  }
  if (request.method !== "GET") return say(response, 405, "GET or POST only.");
  const file = files.get(path);
  return file ? reply(response, 200, file.type, file.body) : say(response, 404, "Not found.");
});
const timer = setTimeout(() => { console.log("30 minutes are up: stopping."); server.close(); server.closeAllConnections(); }, LIFETIME_MS);
server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is already in use. Pick another with --port.` : `Server error: ${error.code ?? error.name}`);
  clearTimeout(timer);
  process.exitCode = 1;
});
server.listen(port, values.phone ? "0.0.0.0" : "127.0.0.1", () => {
  if (!values.phone) return console.log(`Picture check: http://127.0.0.1:${port} (stops by itself after 30 minutes)`);
  const addresses = Object.values(networkInterfaces()).flatMap(list => list ?? []).filter(entry => entry.family === "IPv4" && !entry.internal && isLocalAddress(entry.address));
  if (addresses.length === 0) console.log("This computer has no local network address. Connect it to Wi-Fi, then start again.");
  for (const { address } of addresses) console.log(`On the phone, type this into Safari:  http://${address}:${port}`);
  console.log("If there is more than one address, try them in turn. The phone must be on the same Wi-Fi as this computer.");
  console.log("If Windows asks, allow private networks only. The page stops by itself after 30 minutes.");
});
