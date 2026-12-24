#!/usr/bin/env node
/**
 * Validador de Goal Contracts (R12) — F1.3 Sistema Operativo Claude Code.
 *
 * Uso:
 *   node scripts/governance/validate-goal-contract.mjs                 # valida todos los .yml de .claude/contracts/active/
 *   node scripts/governance/validate-goal-contract.mjs <file.yml>      # valida un archivo especifico
 *   node scripts/governance/validate-goal-contract.mjs --help
 *
 * Exit codes:
 *   0 — todos los contratos validan contra .claude/schemas/goal-contract.schema.json
 *   1 — al menos un contrato falla la validacion
 *   2 — error de configuracion (schema no encontrado, dependencia ausente, YAML invalido)
 *
 * Diseno: validator puro (sin side effects fuera de stdio). Loguea estructurado JSON a stderr
 * para integracion con CI + rollup de metricas R31.
 */

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, resolve, extname, basename, relative } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..", "..");
const SCHEMA_PATH = resolve(REPO_ROOT, ".claude", "schemas", "goal-contract.schema.json");
const DEFAULT_CONTRACTS_DIR = resolve(REPO_ROOT, ".claude", "contracts", "active");

function logJson(level, msg, extra) {
  const entry = Object.assign(
    { ts: new Date().toISOString(), level, msg },
    extra || {},
  );
  process.stderr.write(JSON.stringify(entry) + "\n");
}

function printHelp() {
  const help = [
    "validate-goal-contract.mjs — valida .claude/contracts/active/*.yml contra el schema R12.",
    "",
    "Uso:",
    "  node scripts/governance/validate-goal-contract.mjs                 Valida todos los contratos activos.",
    "  node scripts/governance/validate-goal-contract.mjs <ruta.yml>      Valida un archivo especifico.",
    "  node scripts/governance/validate-goal-contract.mjs --help          Muestra esta ayuda.",
    "",
    "Exit codes: 0 OK, 1 contrato invalido, 2 error de configuracion.",
  ].join("\n");
  process.stdout.write(help + "\n");
}

async function loadDeps() {
  let AjvCtor;
  let addFormats;
  let yaml;
  try {
    const ajvMod = await import("ajv/dist/2020.js");
    AjvCtor = ajvMod.default || ajvMod.Ajv2020 || ajvMod.Ajv;
  } catch (e) {
    logJson("error", "ajv/dist/2020 no se pudo cargar", { err: e.message });
    throw new Error("DEP_AJV_MISSING");
  }
  try {
    const afMod = await import("ajv-formats");
    addFormats = afMod.default || afMod.addFormats || afMod;
  } catch (e) {
    logJson("error", "ajv-formats no se pudo cargar", { err: e.message });
    throw new Error("DEP_AJV_FORMATS_MISSING");
  }
  try {
    const ym = await import("js-yaml");
    yaml = ym.default || ym;
  } catch (e) {
    logJson("error", "js-yaml no se pudo cargar", { err: e.message });
    throw new Error("DEP_JS_YAML_MISSING");
  }
  return { AjvCtor, addFormats, yaml };
}

function readSchema() {
  if (!existsSync(SCHEMA_PATH)) {
    logJson("error", "schema no encontrado", { schemaPath: SCHEMA_PATH });
    throw new Error("SCHEMA_NOT_FOUND");
  }
  const raw = readFileSync(SCHEMA_PATH, "utf8");
  return JSON.parse(raw);
}

function listContractFiles(explicitFile) {
  if (explicitFile) {
    const abs = resolve(process.cwd(), explicitFile);
    if (!existsSync(abs)) {
      logJson("error", "archivo de contrato no existe", { file: abs });
      throw new Error("CONTRACT_NOT_FOUND");
    }
    return [abs];
  }
  if (!existsSync(DEFAULT_CONTRACTS_DIR)) {
    logJson("warn", "directorio de contratos activos no existe; nada que validar", {
      dir: DEFAULT_CONTRACTS_DIR,
    });
    return [];
  }
  const entries = readdirSync(DEFAULT_CONTRACTS_DIR);
  const results = [];
  for (const name of entries) {
    const full = resolve(DEFAULT_CONTRACTS_DIR, name);
    if (!statSync(full).isFile()) continue;
    const ext = extname(name).toLowerCase();
    if (ext === ".yml" || ext === ".yaml") results.push(full);
  }
  return results.sort();
}

function parseYaml(file, yaml) {
  const raw = readFileSync(file, "utf8");
  try {
    return yaml.load(raw);
  } catch (e) {
    logJson("error", "YAML invalido", { file, err: e.message });
    throw new Error("YAML_PARSE_FAILED");
  }
}

function formatErrors(errors) {
  if (!errors || errors.length === 0) return [];
  return errors.map((e) => ({
    instancePath: e.instancePath || "(root)",
    schemaPath: e.schemaPath,
    keyword: e.keyword,
    message: e.message,
    params: e.params,
  }));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return 0;
  }
  const explicitFile = args.find((a) => !a.startsWith("--"));

  let deps;
  try {
    deps = await loadDeps();
  } catch (_e) {
    return 2;
  }

  let schema;
  try {
    schema = readSchema();
  } catch (_e) {
    return 2;
  }

  const ajv = new deps.AjvCtor({ allErrors: true, strict: false });
  deps.addFormats(ajv);
  const validate = ajv.compile(schema);

  let files;
  try {
    files = listContractFiles(explicitFile);
  } catch (_e) {
    return 2;
  }

  if (files.length === 0) {
    logJson("info", "no hay contratos para validar", {});
    return 0;
  }

  let failed = 0;
  for (const file of files) {
    const rel = relative(REPO_ROOT, file) || basename(file);
    let data;
    try {
      data = parseYaml(file, deps.yaml);
    } catch (_e) {
      failed += 1;
      continue;
    }
    const ok = validate(data);
    if (ok) {
      logJson("info", "contrato valido", { file: rel, task_id: data && data.task_id });
    } else {
      failed += 1;
      logJson("error", "contrato invalido", {
        file: rel,
        task_id: data && data.task_id,
        errors: formatErrors(validate.errors),
      });
    }
  }

  logJson("info", "resumen validacion", { total: files.length, ok: files.length - failed, failed });
  return failed === 0 ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    logJson("error", "excepcion no controlada", { err: e && e.message });
    process.exit(2);
  });
