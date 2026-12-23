/** Reads the container registry of the Cloudflare account. */
export const REGISTRY = "registry.cloudflare.com";

/** The image by digest, or undefined when the registry does not have it. */
export const published = async (auth: string, repository: string, tag: string) => {
  const response = await fetch(`https://${REGISTRY}/v2/${repository}/manifests/${tag}`, {
    method: "HEAD",
    headers: {
      authorization: `Basic ${auth}`,
      accept: [
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.docker.distribution.manifest.v2+json",
      ].join(", "),
    },
    signal: AbortSignal.timeout(30_000),
  });

  if (response.status === 404) return undefined;

  const digest = response.headers.get("docker-content-digest");

  if (!response.ok || digest === null)
    throw new Error(`The container registry answered HTTP ${response.status} for ${repository}.`);

  return `${REGISTRY}/${repository}@${digest}`;
};
