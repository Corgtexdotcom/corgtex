import { gzipSync, gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";

// A single league is one aggregate. A trade updates the buyer, seller, cargo,
// standings and request receipt in the same conditional write. No distributed
// lock, process-local source of truth, shared SQL credentials or tenant tables.
export function memoryStore() {
  let saved;
  let tag = 0;
  return {
    async read() {
      return { record: structuredClone(saved), tag };
    },
    async write(before, record) {
      if (tag !== before) return false;
      saved = structuredClone(record);
      tag++;
      return true;
    },
  };
}

export function blobStore(url, authorize, request = fetch) {
  let cached, inFlight;
  async function send(method, headers, body) {
    return request(url, {
      method,
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
      headers: {
        Authorization: "Bearer " + (await authorize()),
        "x-ms-version": "2023-11-03",
        "x-ms-date": new Date().toUTCString(),
        ...headers,
      },
    });
  }
  async function download() {
    const res = await send("GET", {});
    if (res.status === 404 && res.headers.get("x-ms-error-code") === "BlobNotFound") return { tag: null };
    if (!res.ok || !res.headers.get("etag")) throw Error("Game save unavailable");
    const bytes = gunzipSync(Buffer.from(await res.arrayBuffer()), { maxOutputLength: 8 * 1024 * 1024 });
    const record = JSON.parse(bytes.toString("utf8"));
    if (record.format !== 1 || !record.world?.firms || !Number.isSafeInteger(record.revision))
      throw Error("Unexpected game save");
    return { record, tag: res.headers.get("etag") };
  }
  return {
    async read(fresh = false) {
      // Short-lived shared read cache for polls. Never let a slow request
      // replace a newer committed version. A write always checks its ETag.
      if (!fresh && cached && Date.now() < cached.until) return structuredClone(cached.value);
      const value = await (inFlight ??= download().finally(() => {
        inFlight = undefined;
      }));
      if (!cached || (value.record?.revision ?? 0) >= (cached.value.record?.revision ?? 0))
        cached = { value, until: Date.now() + 1800 };
      return structuredClone(cached.value);
    },
    async write(tag, record) {
      const res = await send(
        "PUT",
        {
          "x-ms-blob-type": "BlockBlob",
          "Content-Type": "application/octet-stream",
          ...(tag ? { "If-Match": tag } : { "If-None-Match": "*" }),
        },
        gzipSync(JSON.stringify(record), { level: 1 }),
      );
      if (
        res.status === 412 ||
        (res.status === 409 && res.headers.get("x-ms-error-code") === "BlobAlreadyExists")
      ) {
        cached = undefined;
        return false;
      }
      if (!res.ok || !res.headers.get("etag")) throw Error("Game save not confirmed");
      const value = { record: structuredClone(record), tag: res.headers.get("etag") };
      if (!cached || cached.value.record?.revision < record.revision)
        cached = { value, until: Date.now() + 1800 };
      return true;
    },
  };
}

// Retrying always reruns the intent on the winning state. A failed write
// cannot leave a partial transfer or deliver an expired offer.
export async function transact(store, run, writeIntent = false) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { tag, record } = await store.read(writeIntent || attempt > 0);
    const result = run(record);
    if (!result.save || (await store.write(tag, result.save))) return result.data;
    await delay(15 * (attempt + 1) + Math.floor(Math.random() * 40));
  }
  throw Error("Busy league");
}
