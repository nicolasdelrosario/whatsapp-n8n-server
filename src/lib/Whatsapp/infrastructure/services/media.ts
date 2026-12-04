import { Resolver } from "node:dns/promises";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { BlockList, isIP } from "node:net";
import { basename } from "node:path";
import { InvalidMessageDataError } from "@/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";

const restricted = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  restricted.addSubnet(network, prefix);
}
const resolver = new Resolver({ timeout: 2000, tries: 1 });

async function resolveMediaUrl(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !url.hostname ||
    !url.hostname.includes(".")
  )
    throw new InvalidMessageDataError("mediaUrl must be a public HTTP(S) URL");

  // shortcut: IPv4 only, until there is a tested IPv6 egress policy.
  const addresses =
    isIP(url.hostname) === 4
      ? [url.hostname]
      : await resolver.resolve4(url.hostname).catch(() => []);
  const address = addresses[0];
  if (!address || addresses.some((ip) => restricted.check(ip)))
    throw new InvalidMessageDataError(
      "mediaUrl must resolve to a public IPv4 address",
    );

  return { url, address };
}

export async function readBoundedMedia(
  chunks: AsyncIterable<Buffer>,
  limit: number,
) {
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of chunks) {
    size += chunk.length;
    if (size > limit)
      throw new InvalidMessageDataError(
        "Media exceeds the configured size limit",
      );
    buffers.push(chunk);
  }
  return Buffer.concat(buffers, size);
}

export async function downloadMedia(value: string, limit: number) {
  const { url, address } = await resolveMediaUrl(value);
  const get = url.protocol === "https:" ? httpsGet : httpGet;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        family: 4,
        // Pin the validated IP while preserving the host for HTTP and TLS.
        lookup: (_hostname, _options, callback) => callback(null, address, 4),
        signal: AbortSignal.timeout(10_000),
      },
      resolve,
    ).once("error", reject);
  }).catch(() => {
    throw new InvalidMessageDataError("Could not download media from mediaUrl");
  });

  if (
    response.statusCode !== 200 ||
    Number(response.headers["content-length"]) > limit
  ) {
    response.destroy();
    throw new InvalidMessageDataError(
      "mediaUrl must return a direct response within the size limit",
    );
  }

  const data = await readBoundedMedia(response, limit).catch(
    (error: unknown) => {
      if (error instanceof InvalidMessageDataError) throw error;
      throw new InvalidMessageDataError(
        "Could not download media from mediaUrl",
      );
    },
  );
  const mimetype = response.headers["content-type"]?.split(";")[0]?.trim();
  return {
    data,
    mimetype: mimetype || "application/octet-stream",
    filename: basename(url.pathname) || "attachment",
  };
}
