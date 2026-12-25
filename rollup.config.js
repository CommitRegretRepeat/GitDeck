import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import deckyPlugin from "@decky/rollup";

const config = deckyPlugin();
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const documents = ["DISCLAIMER.md", "LICENSE"].map(path => readFileSync(path, "utf8"));
const digest = createHash("sha256").update(documents.join("\0")).digest("hex");
const paragraphs = documents.flatMap((doc, index) =>
  doc.trim().split(/\r?\n(?:\r?\n)+/).map((p, i) => ({
    heading: index === 1 ? i === 0 : p.startsWith("#"),
    text: p.replace(/^#+ /, "")
  }))
);
config.output.intro = `const installedVersion = ${JSON.stringify(version)};
const termsDocument = ${JSON.stringify(digest)};
const fullNotice = ${JSON.stringify(paragraphs)};`;
config.output.sourcemap = false;
delete config.output.sourcemapPathTransform;
export default config;
