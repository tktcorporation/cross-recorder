// 画面のコードに色の値が直書きされていないかを調べる。色は src/mainview/tokens.css に定義する。
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const utilities = "bg|text|border(?:-[trblxyse])?|ring|ring-offset|inset-ring|outline|fill|stroke|from|via|to|shadow|inset-shadow|drop-shadow|text-shadow|decoration|accent|caret|divide|placeholder";
const palette = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";

const rules = [
  // `&#160;`, `url(#fade)` and `href="#add"` are not colors.
  { name: "hex color", pattern: /(?<!&|url\(["']?|href=["'])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g },
  { name: "literal color function", pattern: /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*(?:[\d.]|$)|\bcolor\(\s*[a-z]/gi },
  { name: "named color", pattern: /(?:(?<![\w-])(?:color|background(?:-color)?|fill|stroke|border(?:-color)?)\s*:\s*|\b(?:fill|stroke|color)=["'])(?:white|black|red)\b/g },
  { name: "Tailwind palette class", pattern: new RegExp(`(?<![\\w-])(?:${utilities})-(?:(?:${palette})-\\d{2,3}|white|black)(?![\\w-])`, "g") },
  { name: "primitive token", pattern: /--primitive-[\w-]+/g },
];

/** Blank matches while keeping line numbers. */
function blank(text) {
  return text.replace(/[^\n]/g, " ");
}

/** Comments and mask declarations never paint a color. Strings are matched first so `"audio/*"` opens no comment. */
function stripUnpainted(source, isCss) {
  const strings = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\.|[^\x60\\])*\x60`;
  const comments = isCss ? String.raw`\/\*[\s\S]*?\*\/` : String.raw`\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$`;
  const code = source.replace(new RegExp(`(${strings})|${comments}`, "gm"),
    (match, string) => string ?? blank(match));
  return isCss ? code.replace(/(?<![\w-])(?:-webkit-)?mask(?:-image)?\s*:[^;{}]*/g, blank) : code;
}

export function findHardcodedColors(source, isCss) {
  const found = [];
  stripUnpainted(source, isCss).split("\n").forEach((text, index) => {
    for (const { name, pattern } of rules) {
      for (const [value] of text.matchAll(pattern)) found.push({ line: index + 1, name, value: value.trim() });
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
