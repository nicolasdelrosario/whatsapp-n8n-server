import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { downloadMedia, readBoundedMedia } from "../src/lib/Whatsapp/infrastructure/services/media";

test("media downloads reject local and non-HTTP URLs", async () => {
  for (const url of [
    "file:///sample",
    "http://localhost/file",
    "http://127.0.0.1/file",
    "http://10.0.0.1/file",
    "http://[::1]/file",
  ]) {
    await assert.rejects(downloadMedia(url, 10), /public/);
  }
});

test("media streams stop at the byte limit without trusting content-length", async () => {
  const stream = () => Readable.from([Buffer.from("first"), Buffer.from("second")]);
  assert.equal((await readBoundedMedia(stream(), 11)).toString(), "firstsecond");
  await assert.rejects(readBoundedMedia(stream(), 10), /size limit/);
});
