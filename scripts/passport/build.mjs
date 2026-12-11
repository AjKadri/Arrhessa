// Builds contracts/arrhessa-passport into contracts/arrhessa-passport/artifacts/arrhessa_passport.wasm.
//
// Same recipe as scripts/gate0, which ME Hub accepted (code id 128): ME Hub runs wasmd 0.43 /
// wasmvm 1.4 and refuses bulk-memory, reference types, sign-extension and float instructions,
// so the build pins Rust 1.81 and lowers sign-extension ops with binaryen's wasm-opt.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const crate = path.resolve(here, "../../contracts/arrhessa-passport");
const built = path.join(crate, "target/wasm32-unknown-unknown/release/arrhessa_passport.wasm");
const out = path.join(crate, "artifacts/arrhessa_passport.wasm");
const wasmOpt = path.join(here, "node_modules/.bin", process.platform === "win32" ? "wasm-opt.cmd" : "wasm-opt");
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32", ...opts });

run("rustup", ["toolchain", "install", "1.81.0", "--profile", "minimal", "--target", "wasm32-unknown-unknown"]);
run("cargo", ["+1.81.0", "build", "--locked", "--release", "--lib", "--target", "wasm32-unknown-unknown"], {
  cwd: crate,
  env: { ...process.env, RUSTFLAGS: "-C link-arg=-s" },
});
if (!fs.existsSync(wasmOpt)) throw new Error("wasm-opt missing: run `npm install` in scripts/passport first");
fs.mkdirSync(path.dirname(out), { recursive: true });
run(wasmOpt, ["-Oz", "--signext-lowering", built, "-o", out]);

const text = execFileSync(wasmOpt, ["--print", out], { encoding: "utf8", maxBuffer: 1 << 28, shell: process.platform === "win32" });
if (/\((f32|f64)\.[a-z]/.test(text)) throw new Error("the wasm contains float instructions; ME Hub will refuse to store it");

const sha = createHash("sha256").update(fs.readFileSync(out)).digest("hex");
console.log(`\nbuilt ${path.relative(process.cwd(), out)}\nsize   ${fs.statSync(out).size} bytes\nsha256 ${sha}`);
