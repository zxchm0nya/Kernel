// Keep the Windows release path and explicit electron-builder CLI options intact.
if (process.platform !== "linux" || process.argv.length > 2) {
  process.argv.splice(2, 0, "--win");
  require("electron-builder/cli.js");
} else {
  const { build, Platform, WinPackager } = require("electron-builder");
  const { NsisTarget } = require("app-builder-lib/out/targets/nsis/NsisTarget");
  const { AppPackageHelper, CopyElevateHelper, UninstallerReader, nsisTemplatesDir } =
    require("app-builder-lib/out/targets/nsis/nsisUtil");
  const fs = require("node:fs/promises");
  const path = require("node:path");

  // Linux builders may lack a 32-bit Wine runtime. Extract the uninstaller
  // with electron-builder's own native reader, as it does on modern macOS.
  // Keep the normal signing step, installer template and size checks.
  class NativeNsis extends NsisTarget {
    async computeScriptAndSignUninstaller(defines, commands, installer, header, archs) {
      if (await this.packager.getResource(this.options.script, "installer.nsi")) {
        return super.computeScriptAndSignUninstaller(defines, commands, installer, header, archs);
      }
      const script = await fs.readFile(path.join(nsisTemplatesDir, "installer.nsi"), "utf8");
      const file = installer + ".uninstaller.exe";
      defines.BUILD_UNINSTALLER = null;
      defines.UNINSTALLER_OUT_FILE = path.win32.join("Z:", file);
      await this.executeMakensis(defines, commands, header + await this.computeFinalScript(script, false, archs));
      await UninstallerReader.exec(installer, file);
      await this.packager.signIf(file);
      delete defines.BUILD_UNINSTALLER;
      defines.UNINSTALLER_OUT_FILE = file;
      return { script, isCustomScript: false };
    }
  }

  class LinuxHost extends WinPackager {
    createTargets(names, register) {
      if (names.includes("nsis")) {
        const helper = new AppPackageHelper(new CopyElevateHelper());
        register("nsis", out => new NativeNsis(this, out, "nsis", helper));
      }
      super.createTargets(names.filter(name => name !== "nsis"), register);
    }
  }

  // Allow an offline Linux builder to reuse the exact cached distribution.
  const zip = process.env.KERNEL_ELECTRON_ZIP;
  if (zip) {
    const version = require("electron/package.json").version;
    const name = "electron-v" + version + "-win32-x64.zip";
    const expected = require("electron/checksums.json")[name];
    const actual = require("node:crypto").createHash("sha256")
      .update(require("node:fs").readFileSync(zip)).digest("hex");
    if (!expected || actual !== expected || path.basename(zip) !== name) throw Error("Unexpected Electron zip");
  }
  build({
    ...(zip ? { config:{ ...require("../package.json").build, electronDist:path.resolve(zip) } } : {}),
    targets: Platform.WINDOWS.createTarget("nsis"),
    platformPackagerFactory: info => new LinuxHost(info),
    publish: "never",
  }).catch(error => {
    console.error(error);
    process.exit(1);
  });
}
