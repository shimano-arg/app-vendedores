import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const files = execFileSync("git", ["-C", repoRoot, "ls-files", "--", "*.md"], {
  encoding: "utf8",
})
  .split(/\r?\n/)
  .filter(Boolean);

const checks = [
  {
    name: "private key material",
    pattern: /-----BEGIN(?: [A-Z]+)? PRIVATE KEY-----/i,
  },
  {
    name: "common access-token prefix",
    pattern: /(?:gh[pousr]_|github_pat_|AIza|xox[baprs]-|AKIA[0-9A-Z]{16})/,
  },
  {
    // R20 Frente B: el patrón original matcheaba también las direcciones
    // sintéticas con TLDs reservados (`.test`, `.local`, `.invalid`,
    // `.localhost`, `.example`), que son explícitamente seguras según
    // RFC 2606 (test/example) y RFC 6762 (local). Esas aparecen en
    // fixtures, seeds de staging y ejemplos de runbook donde son
    // intencionales.
    //
    // La detección sigue siendo completa para TLDs reales (gmail.com,
    // outlook.com, el dominio corporativo, etc.). Un correo sintético
    // tipo `propietario@test.local` NO dispara el gate; uno real
    // tipo `nombre@empresa.com` sí.
    name: "personal email address",
    pattern:
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.(?!test\b|local\b|localhost\b|invalid\b|example\b)[A-Z]{2,}/i,
  },
  {
    name: "local user path",
    pattern: /(?:[A-Z]:[\\/]+Users[\\/]|\/Users\/)/i,
  },
  {
    name: "environment project identifier",
    pattern: /app-vendedores-shimano/i,
  },
  {
    name: "secret-administration command",
    pattern:
      /(?:gcloud\s+secrets|functions:secrets:(?:access|set|destroy|prune)|secretmanager\.googleapis\.com)/i,
  },
];

const failures = [];

for (const file of files) {
  const source = readFileSync(resolve(repoRoot, file), "utf8");

  for (const check of checks) {
    if (check.pattern.test(source)) {
      failures.push(file + ": " + check.name);
    }
  }
}

if (failures.length > 0) {
  console.error("Documentation safety check failed:");
  for (const failure of failures) console.error("- " + failure);
  process.exit(1);
}

console.log(
  "Documentation safety check passed (" + files.length + " Markdown files).",
);
