// Barretenberg 6.1.0's own wasm build, driven the way bb.js 6.1.0 drives it: one msgpack call at a time.
const te = new TextEncoder(), td = new TextDecoder();

// Just enough msgpack for these calls.
function pack(v, out = []) {
  const head = (t, n) => out.push(new Uint8Array([t, n >>> 24, n >>> 16, n >>> 8, n]));
  if (v instanceof Uint8Array) head(0xc6, v.length), out.push(v);
  else if (typeof v === "string") {
    const b = te.encode(v);
    head(0xdb, b.length), out.push(b);
  }
  else if (typeof v === "boolean") out.push(new Uint8Array([v ? 0xc3 : 0xc2]));
  else if (typeof v === "number") head(0xce, v);
  else if (Array.isArray(v)) head(0xdd, v.length), v.forEach((x) => pack(x, out));
  else head(0xdf, Object.keys(v).length), Object.entries(v).forEach(([k, x]) => (pack(k, out), pack(x, out)));
  return out;
}

export function join(parts) {
  const r = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) r.set(p, o), (o += p.length);
  return r;
}

function unpack(b) {
  const d = new DataView(b.buffer, b.byteOffset, b.length);
  let o = 0;
  const bin = (n) => b.slice(o, (o += n)), arr = (n) => Array.from({ length: n }, read);
  const map = (n) => Object.fromEntries(Array.from({ length: n }, () => [read(), read()]));
  const u8 = () => b[o++], u16 = () => d.getUint16((o += 2) - 2), u32 = () => d.getUint32((o += 4) - 4);
  function read() {
    const t = b[o++];
    if (t < 0x80) return t;
    if (t < 0x90) return map(t & 15);
    if (t < 0xa0) return arr(t & 15);
    if (t < 0xc0) return td.decode(bin(t & 31));
    switch (t) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return bin(u8());
      case 0xc5: return bin(u16());
      case 0xc6: return bin(u32());
      case 0xcc: return u8();
      case 0xcd: return u16();
      case 0xce: return u32();
      case 0xd9: return td.decode(bin(u8()));
      case 0xda: return td.decode(bin(u16()));
      case 0xdc: return arr(u16());
      case 0xdd: return arr(u32());
      case 0xde: return map(u16());
      default: throw new Error("msgpack " + t.toString(16));
    }
  }
  return read();
}

function imports(memory, spawn, cores) {
  const str = (p) => {
    const m = new Uint8Array(memory.buffer);
    let i = (p >>>= 0);
    while (m[i]) i++;
    return td.decode(m.slice(p, i));
  };
  return {
    wasi_snapshot_preview1: {
      random_get(p, n) {
        const r = new Uint8Array(n); // getRandomValues refuses shared memory, and more than 64 KiB at once
        for (let i = 0; i < n; i += 65536) crypto.getRandomValues(r.subarray(i, i + 65536));
        new Uint8Array(memory.buffer).set(r, p >>> 0);
        return 0;
      },
      clock_time_get(id, precision, p) {
        new DataView(memory.buffer).setBigUint64(p >>> 0, BigInt(Date.now()) * 1000000n, true);
        return 0;
      },
      proc_exit() {
        throw new Error("the prover stopped");
      },
    },
    env: {
      memory,
      logstr() {},
      throw_or_abort_impl(p) {
        throw new Error(str(p));
      },
      env_hardware_concurrency: () => cores,
    },
    wasi: { "thread-spawn": spawn },
  };
}

/** A helper thread's side: the same module on the same memory. */
export async function helper(module, memory) {
  const no = () => {
    throw new Error("no nested threads");
  };
  return (await WebAssembly.instantiate(module, imports(memory, no, 1))).exports;
}

/** Returns call(name, input). More than one thread needs `script` (this worker's own URL) and must run in a worker. */
export async function barretenberg(module, threads = 1, script) {
  // shortcut: 1 GiB ceiling, not tried on iPhones; lower it if creating the memory fails there.
  const memory = new WebAssembly.Memory({ initial: 40, maximum: 16384, shared: true });
  const helpers = await Promise.all(
    Array.from({ length: threads - 1 }, () => new Promise((ok, no) => {
      const w = new Worker(script, { type: "module" });
      w.onmessage = ({ data }) => (data === "ready" ? ok(w) : no(new Error(data.error)));
      w.onerror = (e) => no(new Error(e.message || "a prover thread did not start"));
      w.postMessage({ module, memory });
    })),
  );
  let id = 1, next = 0;
  // shortcut: a helper that dies in the middle of a proof leaves this waiting for ever; add a time limit if seen.
  const spawn = (arg) => (helpers[next++ % helpers.length].postMessage({ tid: id, arg }), id++);
  const { exports: x } = await WebAssembly.instantiate(module, imports(memory, spawn, threads));
  x._initialize();
  const room = 1 << 16, out = x.bbmalloc(room) >>> 0;
  return (name, input) => {
    const b = join(pack([[name, input]])), p = x.bbmalloc(b.length) >>> 0;
    new Uint8Array(memory.buffer).set(b, p);
    let v = new DataView(memory.buffer);
    v.setUint32(out, out + 8, true);
    v.setUint32(out + 4, room - 8, true);
    x.bbapi(p, b.length, out, out + 4);
    x.bbfree(p);
    v = new DataView(memory.buffer);
    const at = v.getUint32(out, true), n = v.getUint32(out + 4, true);
    const [kind, r] = unpack(new Uint8Array(memory.buffer).slice(at, at + n));
    if (/Error/.test(kind)) throw new Error(`${name}: ${r.message ?? JSON.stringify(r)}`);
    return r;
  };
}
