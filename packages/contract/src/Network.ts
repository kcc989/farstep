/**
 * Network access for workspace containers. Every request leaves the container
 * through the egress proxy, which allows a host by the environment's level:
 *
 * - none: only GitHub, the vendor CLI's own service and network-secret hosts.
 * - limited: those, plus the package-manager allowlist (when on) and the
 *   environment's own hosts.
 * - full: any host.
 *
 * Under limited, a chat's agent may also read (GET or HEAD, never send to) a host
 * that its owner's messages, its search results or a page it read named. The
 * thread keeps that list (`isKnownWebHost` in Web.ts); the proxy asks it.
 */
import type { Environment } from "./Environment.ts";

/** Hosts every level reaches: repositories are cloned and pushed through the proxy. */
export const GITHUB_HOSTS: ReadonlyArray<string> = [
  "github.com",
  "www.github.com",
  "api.github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "raw.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "uploads.github.com",
];

export interface HostGroup {
  readonly name: string;
  readonly hosts: ReadonlyArray<string>;
}

/** The "Allow package managers" list for Limited, after Claude Code on the web's default list. */
export const PACKAGE_MANAGER_HOSTS: ReadonlyArray<HostGroup> = [
  {
    name: "Anthropic services",
    hosts: [
      "api.anthropic.com",
      "docs.claude.com",
      "platform.claude.com",
      "code.claude.com",
      "claude.ai",
      "claude.com",
      "support.claude.com",
      "anthropic.com",
      "www.anthropic.com",
    ],
  },
  {
    name: "Version control",
    hosts: [
      "npm.pkg.github.com",
      "pkg-npm.githubusercontent.com",
      "avatars.githubusercontent.com",
      "camo.githubusercontent.com",
      "gist.github.com",
      "gitlab.com",
      "www.gitlab.com",
      "registry.gitlab.com",
      "bitbucket.org",
      "www.bitbucket.org",
      "api.bitbucket.org",
    ],
  },
  {
    name: "Container registries",
    hosts: [
      "registry-1.docker.io",
      "auth.docker.io",
      "index.docker.io",
      "hub.docker.com",
      "www.docker.com",
      "production.cloudflare.docker.com",
      "production.cloudfront.docker.com",
      "download.docker.com",
      "gcr.io",
      "*.gcr.io",
      "ghcr.io",
      "mcr.microsoft.com",
      "*.data.mcr.microsoft.com",
      "public.ecr.aws",
    ],
  },
  {
    name: "Cloud platforms",
    hosts: [
      "cloud.google.com",
      "accounts.google.com",
      "gcloud.google.com",
      "*.googleapis.com",
      "azure.com",
      "portal.azure.com",
      "microsoft.com",
      "www.microsoft.com",
      "*.microsoftonline.com",
      "packages.microsoft.com",
      "dotnet.microsoft.com",
      "dot.net",
      "visualstudio.com",
      "dev.azure.com",
      "*.amazonaws.com",
      "*.api.aws",
      "oracle.com",
      "www.oracle.com",
      "java.com",
      "www.java.com",
      "java.net",
      "www.java.net",
      "download.oracle.com",
      "yum.oracle.com",
      "*.r2.cloudflarestorage.com",
    ],
  },
  {
    name: "JavaScript",
    hosts: [
      "registry.npmjs.org",
      "www.npmjs.com",
      "www.npmjs.org",
      "npmjs.com",
      "npmjs.org",
      "yarnpkg.com",
      "registry.yarnpkg.com",
      "repo.yarnpkg.com",
      "jsr.io",
      "npm.jsr.io",
      "bun.sh",
      "nodejs.org",
      "www.nodejs.org",
    ],
  },
  {
    name: "Python",
    hosts: [
      "pypi.org",
      "www.pypi.org",
      "files.pythonhosted.org",
      "pythonhosted.org",
      "test.pypi.org",
      "pypi.python.org",
      "pypa.io",
      "www.pypa.io",
      "astral.sh",
      "repo.anaconda.com",
      "conda.anaconda.org",
      "anaconda.org",
      "anaconda.com",
      "www.anaconda.com",
    ],
  },
  {
    name: "Ruby",
    hosts: [
      "rubygems.org",
      "www.rubygems.org",
      "api.rubygems.org",
      "index.rubygems.org",
      "ruby-lang.org",
      "www.ruby-lang.org",
      "rubyonrails.org",
      "www.rubyonrails.org",
      "rvm.io",
      "get.rvm.io",
    ],
  },
  {
    name: "Rust",
    hosts: [
      "crates.io",
      "www.crates.io",
      "index.crates.io",
      "static.crates.io",
      "rustup.rs",
      "sh.rustup.rs",
      "static.rust-lang.org",
      "www.rust-lang.org",
    ],
  },
  {
    name: "Go",
    hosts: [
      "proxy.golang.org",
      "sum.golang.org",
      "index.golang.org",
      "golang.org",
      "www.golang.org",
      "go.dev",
      "goproxy.io",
      "pkg.go.dev",
    ],
  },
  {
    name: "JVM",
    hosts: [
      "maven.org",
      "repo.maven.org",
      "central.maven.org",
      "repo1.maven.org",
      "repo.maven.apache.org",
      "maven.google.com",
      "gradle.org",
      "www.gradle.org",
      "services.gradle.org",
      "plugins.gradle.org",
      "plugins-artifacts.gradle.org",
      "kotlinlang.org",
      "www.kotlinlang.org",
      "spring.io",
      "repo.spring.io",
    ],
  },
  {
    name: "Other package managers",
    hosts: [
      "packagist.org",
      "www.packagist.org",
      "repo.packagist.org",
      "nuget.org",
      "www.nuget.org",
      "api.nuget.org",
      "pub.dev",
      "api.pub.dev",
      "hex.pm",
      "www.hex.pm",
      "cpan.org",
      "www.cpan.org",
      "metacpan.org",
      "www.metacpan.org",
      "api.metacpan.org",
      "cocoapods.org",
      "www.cocoapods.org",
      "cdn.cocoapods.org",
      "haskell.org",
      "www.haskell.org",
      "hackage.haskell.org",
      "swift.org",
      "www.swift.org",
    ],
  },
  {
    name: "Linux distributions",
    hosts: [
      "deb.debian.org",
      "security.debian.org",
      "archive.ubuntu.com",
      "security.ubuntu.com",
      "ubuntu.com",
      "www.ubuntu.com",
      "*.ubuntu.com",
      "ppa.launchpad.net",
      "launchpad.net",
      "www.launchpad.net",
      "*.nixos.org",
    ],
  },
  {
    name: "Development tools",
    hosts: [
      "dl.k8s.io",
      "pkgs.k8s.io",
      "k8s.io",
      "www.k8s.io",
      "releases.hashicorp.com",
      "apt.releases.hashicorp.com",
      "rpm.releases.hashicorp.com",
      "archive.releases.hashicorp.com",
      "hashicorp.com",
      "www.hashicorp.com",
      "apache.org",
      "www.apache.org",
      "archive.apache.org",
      "downloads.apache.org",
      "eclipse.org",
      "www.eclipse.org",
      "download.eclipse.org",
      "developer.apple.com",
      "developer.android.com",
      "pkg.stainless.com",
      "binaries.prisma.sh",
    ],
  },
  {
    name: "Monitoring, mirrors and schemas",
    hosts: [
      "http-intake.logs.datadoghq.com",
      "*.datadoghq.com",
      "*.datadoghq.eu",
      "api.honeycomb.io",
      "sourceforge.net",
      "*.sourceforge.net",
      "packagecloud.io",
      "*.packagecloud.io",
      "fonts.googleapis.com",
      "fonts.gstatic.com",
      "json-schema.org",
      "www.json-schema.org",
      "json.schemastore.org",
      "www.schemastore.org",
      "*.modelcontextprotocol.io",
    ],
  },
];

/** `*.example.com` matches subdomains of example.com, not example.com itself. */
export const hostMatches = (host: string, pattern: string) => {
  const lower = host.toLowerCase();
  const rule = pattern.toLowerCase().trim();

  if (rule.startsWith("*.")) return lower.endsWith(rule.slice(1)) && lower.length > rule.length - 1;

  return lower === rule;
};

/** The parts of an environment that decide what a container may reach. */
export type NetworkPolicy = Pick<
  Environment,
  "network" | "packageManagers" | "allowedHosts" | "secrets"
>;

/** With no environment, a container gets Limited with package managers. */
export const DEFAULT_POLICY: NetworkPolicy = {
  network: "limited",
  packageManagers: true,
  allowedHosts: [],
  secrets: [],
};

/** May a container under this policy reach the host? `extra` holds the vendor CLI's own hosts. */
export const hostAllowed = (policy: NetworkPolicy, host: string, extra: ReadonlyArray<string>) => {
  if (policy.network === "full") return true;

  const always = [...GITHUB_HOSTS, ...extra, ...policy.secrets.map((secret) => secret.host)];

  if (always.some((pattern) => hostMatches(host, pattern))) return true;

  if (policy.network === "none") return false;

  const listed = policy.packageManagers
    ? [...PACKAGE_MANAGER_HOSTS.flatMap((group) => group.hosts), ...policy.allowedHosts]
    : policy.allowedHosts;

  return listed.some((pattern) => hostMatches(host, pattern));
};
