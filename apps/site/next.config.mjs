import path from "node:path";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  // Next inlines this value during the build. Runtime environment overrides
  // cannot identify an older image as the approved site release.
  env: {
    CORGTEX_SITE_BUILD_SHA: /^[a-f0-9]{40}$/.test(process.env.CORGTEX_RELEASE_GIT_SHA ?? "")
      ? process.env.CORGTEX_RELEASE_GIT_SHA : "unknown",
  },
  output: "standalone",
  outputFileTracingRoot: path.join(process.cwd(), "../.."),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Link",
            value: '<\\/llms.txt>; rel="llms-txt"',
          },
        ],
      },
    ];
  },
};

export default withNextIntl(config);
