import { CARD_HOST_CSP } from "@openstudy/card-runtime";

/** Meta tags shared by the server-rendered app document and the offline shell. */
export const DOCUMENT_HEAD_META = [
  { charSet: "utf-8" },
  { httpEquiv: "Content-Security-Policy", content: CARD_HOST_CSP },
  {
    name: "viewport",
    content: "width=device-width, initial-scale=1, interactive-widget=resizes-content",
  },
  { name: "theme-color", content: "#1c2430" },
] as const;

/** PWA manifest and icon links shared by the server-rendered app document and the offline shell. */
export const DOCUMENT_HEAD_LINKS = [
  { rel: "manifest", href: "/manifest.webmanifest" },
  { rel: "icon", href: "/icons/icon.svg", type: "image/svg+xml" },
  { rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" },
] as const;

const HTML_ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  charSet: "charset",
  httpEquiv: "http-equiv",
};

function renderTag(tag: "meta" | "link", attributes: Readonly<Record<string, string>>): string {
  const rendered = Object.entries(attributes)
    .map(([name, value]) => {
      const escaped = value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
      return ` ${HTML_ATTRIBUTE_NAMES[name] ?? name}="${escaped}"`;
    })
    .join("");
  return `<${tag}${rendered}>`;
}

/** The shared head tags as static HTML, with `title` between the meta tags and the links. */
export function renderDocumentHeadHtml(title: string): string {
  return [
    ...DOCUMENT_HEAD_META.map((meta) => renderTag("meta", meta)),
    `<title>${title}</title>`,
    ...DOCUMENT_HEAD_LINKS.map((link) => renderTag("link", link)),
  ].join("");
}
