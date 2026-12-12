import { execFileSync } from "node:child_process";
import { lstatSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

export function installPythonRuntime({
  python,
  venv,
  requirements,
  run = execFileSync
}) {
  const executable = join(venv, "bin", "python");
  let backup;
  if (lstatSync(venv, { throwIfNoEntry: false })) {
    try {
      run(executable, [
        "-c",
        "import sys, pip; sys.exit(sys.version_info < (3, 11) or sys.prefix == sys.base_prefix)"
      ], { stdio: "ignore" });
    } catch {
      // Homebrew can remove an old interpreter. An in-place venv update
      // leaves bin/python pointing to the missing minor version.
      backup = `${venv}.invalid-${Date.now()}.bak`;
      renameSync(venv, backup);
    }
  }

  try {
    if (!lstatSync(venv, { throwIfNoEntry: false })) {
      run(python, ["-m", "venv", venv], { stdio: "inherit" });
    }
    run(executable, [
      "-m", "pip", "install", "--disable-pip-version-check", "-r", requirements
    ], { stdio: "inherit" });
    run(executable, ["-c", "import hid, PIL.Image"], { stdio: "inherit" });
  } catch (error) {
    if (backup) {
      // Only the partially created replacement may be removed.
      rmSync(venv, { recursive: true, force: true });
      renameSync(backup, venv);
    }
    throw error;
  }
  if (backup) console.warn(`Previous Python environment preserved at ${backup}`);
  return executable;
}
