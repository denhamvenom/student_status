// Real-browser check of the picture engine (src/graphics): builds one small page with the real engine and serves it for 30 minutes.
//   bun apps/media/scripts/picture-check.ts --out <folder> [--phone] [--port 5176]
// Open the address it prints and press the button. The pictures and report.json arrive in <folder>/results, which must be empty at the start. It answers this computer only, or with
// --phone also other devices on the local network. It takes nothing but the result files named in picture-check/names.ts.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";
import { contentSecurityPolicy } from "../headers.ts";
import { REPORT_NAME, REPORT_NAMES, RESULT_NAMES } from "./picture-check/names.ts";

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

if (existsSync(results) && readdirSync(results).length > 0) {
  console.error(`There are already results in ${results}. Choose another folder, so two checks are never mixed.`);
  process.exit(1);
}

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

/**
 * Whether the page was asked for by this computer's own address. A web page elsewhere can point its own name at this computer; the browser then sends that
 * name as the Host. Asked each time, because the address can change while the check runs.
 */
function isOwnHost(host: string | undefined): boolean {
  const own = Object.values(networkInterfaces()).flatMap(list => list ?? []).filter(entry => entry.family === "IPv4").map(entry => entry.address);
  return ["127.0.0.1", "localhost", ...own].some(name => host?.toLowerCase() === `${name}:${port}`);
}

function reply(response: ServerResponse, status: number, type: string, body: Buffer | string): void {
  response.writeHead(status, { ...baseHeaders, "Content-Type": type });
  response.end(body);
}
const say = (response: ServerResponse, status: number, text: string) => reply(response, status, "text/plain; charset=utf-8", `${text}\n`);

function takeResult(request: IncomingMessage, response: ServerResponse, name: string): void {
  // Another web page open on the same device must not be able to send files here.
  if (request.headers.origin !== `http://${request.headers.host}`) return say(response, 403, "Only the check page can send results.");
  const limit = REPORT_NAMES.includes(name) ? MAX_REPORT_BYTES : MAX_PICTURE_BYTES;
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
    if (name === REPORT_NAME) console.log(`\nThe check is finished and the results have arrived. You can close this window.\n${join(results, name)}`);
  });
}

const server = createServer((request, response) => {
  if (!isLocalAddress(request.socket.remoteAddress)) return say(response, 403, "Local network only.");
  if (!isOwnHost(request.headers.host)) return say(response, 403, "Open the address this computer shows.");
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
  const [first, ...others] = phoneAddresses();
  if (!first) return console.log("This computer has no local network address. Connect it to Wi-Fi, then start again.");
  console.log(`\n${large("http://")}\n\n${large(`${first}:${port}`)}\n\n  http://${first}:${port}\n`);
  console.log("  1. On the iPhone, on the same Wi-Fi as this computer, open Safari and type the address above.");
  console.log("  2. Press Start the check, and keep this window open until the phone says it is done.\n");
  if (others.length > 0) console.log(`  Only if that address does not open, try: ${others.map(address => `http://${address}:${port}`).join("  ")}`);
});

/** This computer's local addresses, the one a phone can most likely reach first: that of a real Wi-Fi or Ethernet adapter with a way to the internet. */
function phoneAddresses(): string[] {
  const all = Object.values(networkInterfaces()).flatMap(list => list ?? []).filter(entry => entry.family === "IPv4" && !entry.internal && isLocalAddress(entry.address)).map(entry => entry.address);
  const likely = process.platform === "win32" ? gatewayAddresses().filter(address => all.includes(address)) : [];
  return [...new Set([...likely, ...all])];
}

/** `-Physical` leaves out WSL, Hyper-V, VirtualBox and VPN adapters. */
function gatewayAddresses(): string[] {
  const command = `$real = (Get-NetAdapter -Physical | Where-Object Status -eq 'Up').ifIndex
Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Where-Object { $real -contains $_.ifIndex } | Sort-Object { $_.RouteMetric + $_.ifMetric } |
  ForEach-Object { (Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $_.ifIndex).IPAddress }`;
  try {
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", timeout: 15_000 }).split(/\s+/).filter(Boolean);
  } catch (error) {
    console.log(`Windows didn’t say which address is the Wi-Fi one, so the first may not be right. (${error instanceof Error ? error.name : "unknown"})`);
    return [];
  }
}

/** The address in letters five lines high, to be read from across a desk. */
function large(text: string): string {
  const letters: Record<string, string> = {
    "0": "███ █ █ █ █ █ █ ███", "1": " █  ██   █   █  ███", "2": "███   █ ███ █   ███", "3": "███   █ ███   █ ███", "4": "█ █ █ █ ███   █   █",
    "5": "███ █   ███   █ ███", "6": "███ █   ███ █ █ ███", "7": "███   █   █   █   █", "8": "███ █ █ ███ █ █ ███", "9": "███ █ █ ███   █ ███",
    ".": "                 █ ", ":": "     █       █     ", "/": "  █   █  █  █   █  ", h: "█   █   ███ █ █ █ █", t: " █  ███  █   █   ██", p: "    ██  █ █ ██  █  ",
  };
  return [0, 1, 2, 3, 4].map(row => `  ${[...text].map(letter => (letters[letter] ?? "").slice(row * 4, row * 4 + 3).padEnd(3)).join("  ")}`).join("\n");
}
