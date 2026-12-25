import { readFileSync } from "node:fs";
import deckyPlugin from "@decky/rollup";

const config = deckyPlugin();
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
config.output.intro = `const installedVersion = ${JSON.stringify(version)};`;
config.output.sourcemap = false;
delete config.output.sourcemapPathTransform;
export default config;
