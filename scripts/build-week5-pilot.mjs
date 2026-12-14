import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = mkdtempSync(join(tmpdir(), "camasir-week5-pilot-"));
for (const dir of ["functions", "worker"]) mkdirSync(join(output, dir));
const read = file => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
const write = (file, content) => writeFileSync(join(output, file), content);

function replace(source, original, replacement) {
  if (!original || !source.includes(original) || source.indexOf(original) !== source.lastIndexOf(original)) {
    throw new Error("Beklenen kaynak bloğu tekil değil. Paket tekrar incelenmeli.");
  }
  return source.replace(original, () => replacement);
}

function block(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  if (first < 0 || last < 0) throw new Error("Beklenen kaynak bloğu bulunamadı.");
  return source.slice(first, last);
}

let laundry = read("functions/laundry.js");
laundry = replace(laundry, block(laundry, '    case "machine": {', '    case "member": {'), read("scripts/week5-legacy-machine.txt"));
laundry = replace(laundry, block(laundry, "function protectWaitingRoom(", "function clean("), "");
laundry = replace(laundry, '      requireRule(!args.id || (machine && !machine.lifecycle), "Makine kullanıma açık değil.");\n', "");
const operation = block(laundry, '    case "machineOperation": {', '    case "report": {');
const unload = block(operation, '    case "machineOperation": {', '      requireRule(!machine.uid');
laundry = replace(laundry, operation, unload.replace(
  'requireRule(machine && machine.lifecycle !== "ARCHIVED", "Makine bulunamadı.");',
  'requireRule(machine, "Makine bulunamadı.");',
) + '      throw new Error("Bilinmeyen işlem.");\n    }\n');
if (/MAINTENANCE|ARCHIVED|protectWaitingRoom|numberChanged/.test(laundry)) {
  throw new Error("Pakette kapsam dışı makine işlemleri bulundu.");
}
write("functions/laundry.js", laundry);

let service = read("functions/service.js");
service = replace(service, 'state.machines.filter(item => item.lifecycle !== "ARCHIVED").map', "state.machines.map");
service = replace(service, "        change(state, uid, action, args, now, state.joinCode, maintainUsageSummary);", [
  '        if (action === "machineOperation" && !allowed?.(state.machines.find(item => item.id === args.id) || {}, uid)) {',
  '          throw new Error("Bu yönetici işlemi yalnızca tanımlı test makinesinde yapılabilir.");',
  "        }",
  "        change(state, uid, action, args, now, state.joinCode, maintainUsageSummary);",
].join("\n"));
write("functions/service.js", service);

for (const file of ["manager-access.js", "kyk-access.js", "wait-estimate.js", "usage-statistics.js"]) {
  write("functions/" + file, read("functions/" + file));
}
for (const file of readdirSync(join(root, "worker")).filter(file => file.endsWith(".mjs"))) {
  write("worker/" + file, read("worker/" + file));
}
const options = process.argv.slice(2);
if (options.length === 0) {
  write("wrangler.jsonc", read("wrangler.jsonc"));
} else if (options.length === 1 && options[0] === "--general") {
  const config = JSON.parse(read("wrangler.jsonc"));
  config.vars.UNLOAD_REMINDER_MODE = "general";
  config.vars.UNLOAD_REMINDER_TEST_SCOPE = "";
  config.vars.USAGE_STATS_MODE = "general";
  write("wrangler.jsonc", JSON.stringify(config, null, 2) + "\n");
} else {
  throw new Error("Bilinmeyen paketleme seçeneği.");
}
console.log(output);
