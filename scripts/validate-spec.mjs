// Validates spec fixtures, the font manifest and printer profiles with Ajv.
// Usage: npm install --no-save ajv@8 && node scripts/validate-spec.mjs
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ajv = new Ajv2020({ allErrors: true, strict: false });

function compile(path) {
  return ajv.compile(JSON.parse(readFileSync(path, "utf8")));
}

function check(validate, path) {
  const doc = JSON.parse(readFileSync(path, "utf8"));
  if (!validate(doc)) {
    console.error(path);
    console.error(validate.errors);
    return false;
  }
  return true;
}

let ok = true;
const template = compile(join(root, "spec/schema/label-template-1.0.json"));
const fixtures = join(root, "spec/fixtures");
for (const name of readdirSync(fixtures)) {
  const dir = join(fixtures, name);
  if (!statSync(dir).isDirectory()) continue;
  const tpl = join(dir, "template.json");
  try {
    statSync(tpl);
  } catch {
    continue;
  }
  ok = check(template, tpl) && ok;
}

const catalog = compile(join(root, "spec/schema/template-catalog-1.0.json"));
ok = check(catalog, join(fixtures, "builtin-catalog.json")) && ok;

const profile = compile(join(root, "printers/profile.schema.json"));
for (const name of readdirSync(join(root, "printers"))) {
  if (!name.endsWith(".json") || name === "profile.schema.json") continue;
  ok = check(profile, join(root, "printers", name)) && ok;
}

const fonts = compile(join(root, "spec/schema/font-manifest-1.0.json"));
ok = check(fonts, join(root, "fonts/manifest.json")) && ok;

const expr = JSON.parse(readFileSync(join(fixtures, "expr-cases.json"), "utf8"));
if (!Array.isArray(expr.cases) || expr.cases.length < 20) {
  console.error("expr-cases.json is missing its boundary table");
  ok = false;
}
for (const c of expr.cases) {
  if (!c.name || !Array.isArray(c.warnings)) {
    console.error("expr case needs name and warnings:", c.name);
    ok = false;
  }
  if (c.error != null && (typeof c.error !== "string" || c.error === "")) {
    console.error("expr case error must be a non-empty string:", c.name);
    ok = false;
  }
  if (c.kind === "copies" && c.error && c.copies != null) {
    console.error("copies error case must not also set copies:", c.name);
    ok = false;
  }
}

if (!ok) process.exit(1);
console.log("validate-spec: ok");
