// Synthetic MP4/MOV bytes for tests. Each helper builds boxes the way the container does: 4-byte size, 4-byte type, payload.
export const ascii = (text: string) => Uint8Array.from(text, ch => ch.charCodeAt(0) & 0xff);
export const concat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
export const u32 = (n: number) => Uint8Array.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
export const box = (type: string, ...payload: Uint8Array[]) => { const body = concat(...payload); return concat(u32(8 + body.length), type === "©xyz" ? Uint8Array.from([0xa9, 0x78, 0x79, 0x7a]) : ascii(type), body); };
export const ftyp = (brand = "isom") => box("ftyp", ascii(brand), u32(512), ascii("isom"));
export const mvhd = (timescale = 1000, duration = 5000) => box("mvhd", u32(0), u32(0), u32(0), u32(timescale), u32(duration), new Uint8Array(80));
export const mdat = (size = 64) => box("mdat", new Uint8Array(size).fill(7));
export const trak = () => box("trak", box("mdia", box("minf", box("stbl", u32(0), u32(0)))));
export const moov = (...extra: Uint8Array[]) => box("moov", mvhd(), trak(), ...extra);
export const good = (...extra: Uint8Array[]) => concat(ftyp(), mdat(), moov(...extra));

