import fs from "node:fs";
import path from "node:path";

// Operators mount separate read-only secret files. Do not print their paths,
// contents or underlying filesystem exceptions in public errors.
export function secret(file) {
  try {
    if (!path.isAbsolute(file)) throw Error();
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 65536 ||
        (process.platform !== "win32" && (stat.mode & 0o077))) throw Error();
    return fs.readFileSync(file);
  } catch { throw Error("Missing or unsafe secret file"); }
}
