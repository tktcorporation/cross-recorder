// 画面のコードに色の値が直書きされていないかを調べる。色は src/mainview/tokens.css に定義する。
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const utilities = "bg|text|border|ring|ring-offset|outline|fill|stroke|from|via|to|shadow|decoration|accent|caret|divide|placeholder";
const palette = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";

const rules = [
  { name: "hex color", pattern: /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g },
  { name: "literal color function", pattern: /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]/g },
  { name: "Tailwind palette class", pattern: new RegExp(`(?<![\\w-])(?:${utilities})-(?:(?:${palette})-\\d{2,3}|white|black)(?![\\w-])`, "g") },
];

/** Comments and mask declarations never paint a color, so blank them while keeping line numbers. */
function blank(source, pattern) {
  return source.replace(pattern, (match) => match.replace(/[^\n]/g, " "));
}

export function findHardcodedColors(source, isCss) {
  let code = blank(source, /\/\*[\s\S]*?\*\//g);
  code = isCss
    ? blank(code, /(?<![\w-])(?:-webkit-)?mask(?:-image)?\s*:[^;{}]*/g)
    : blank(code, /(?<=^|\s)\/\/.*$/gm);
  const found = [];
  code.split("\n").forEach((text, index) => {
    for (const { name, pattern } of rules) {
      for (const [value] of text.matchAll(pattern)) found.push({ line: index + 1, name, value });
    }
  });
  return found;
}

const tokenFile = "src/mainview/tokens.css";

function main(root) {
  const directory = join(root, "src/mainview");
  const files = readdirSync(directory, { recursive: true })
    .map((file) => join(directory, file))
    .filter((file) => /\.(css|tsx?)$/.test(file) && !/\.test\.tsx?$/.test(file))
    .filter((file) => relative(root, file).replaceAll("\\", "/") !== tokenFile);
  const problems = files.flatMap((file) =>
    findHardcodedColors(readFileSync(file, "utf8"), file.endsWith(".css"))
      .map(({ line, name, value }) => `${relative(root, file)}:${line}: ${name} "${value}"`));
  if (!problems.length) return;
  console.error(`${problems.join("\n")}\n\nDefine the color as a token in ${tokenFile} and use its name.`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(resolve(import.meta.dirname, ".."));
}
