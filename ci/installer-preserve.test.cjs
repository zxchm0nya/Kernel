// Exercise the actual NSIS data hooks without running an uninstaller, touching
// the registry, writing shortcuts or needing a real Kernel installation.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

test("NSIS preserves local data on update, cancellation, failure and retry",
  { skip:process.platform !== "win32" }, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"Kernel тест "));
    t.after(() => fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
    const root = path.join(dir,"Kernel");
    const backup = root + ".kernel-backup";
    const names = ["models","skills","workspace","projects","data"];
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root,"Kernel.exe"),"fixture");
    for (const name of names) {
      fs.mkdirSync(path.join(root,name));
      fs.writeFileSync(path.join(root,name,"файл.txt"),name);
    }
    const hooks = fs.readFileSync("build/installer.nsh","utf8")
      .replace(/ReadRegStr \$KernelPrevious SHELL_CONTEXT [^\r\n]+/, 'StrCpy $KernelPrevious "$EXEDIR\\Kernel"');
    assert.doesNotMatch(hooks,/!macro customInit\b|ReadRegStr \$KernelPrevious/);
    fs.writeFileSync(path.join(dir,"hooks.nsh"),hooks);
    const script = String.raw`
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "fixture.exe"
!define INSTALL_MODE_PER_ALL_USERS
!define INSTALL_REGISTRY_KEY "Software\KernelTestUnused"
Var installMode
!include "hooks.nsh"
!insertmacro customHeader
Function .onInit
  StrCpy $installMode CurrentUser
  StrCpy $INSTDIR "$EXEDIR\Kernel"
  IfFileExists "$EXEDIR\cancel" 0 +3
  SetErrorLevel 17
  Quit
FunctionEnd
Section
  IfFileExists "$EXEDIR\Kernel.kernel-backup\models\файл.txt" +3
  SetErrorLevel 31
  Quit
  IfFileExists "$EXEDIR\fail" 0 +2
  Abort
  !insertmacro KernelRestoreAll "$INSTDIR"
SectionEnd
`;
    fs.writeFileSync(path.join(dir,"test.nsi"),"\uFEFF"+script);
    const opts = {cwd:dir,windowsHide:true,encoding:"utf8",timeout:20000};
    const build = spawnSync(process.env.MAKENSIS || "makensis.exe",["/V2","test.nsi"],opts);
    assert.equal(build.status,0,build.error?.message || build.stdout+build.stderr);
    for (const mode of ["cancel","install","retry","fail","existing"]) {
      const marker = path.join(dir,mode);
      fs.writeFileSync(marker,"1");
      if (mode === "existing") {
        fs.mkdirSync(backup);
        fs.writeFileSync(path.join(backup,"unrelated"),"keep");
      }
      const run = spawnSync(path.join(dir,"fixture.exe"),[],opts);
      const expected = {cancel:17,install:0,retry:0,fail:2,existing:2};
      assert.equal(run.status,expected[mode],mode+" "+run.error);
      for(const name of names)
        assert.equal(fs.readFileSync(path.join(root,name,"файл.txt"),"utf8"),name,mode);
      if(mode === "existing") assert.equal(fs.readFileSync(path.join(backup,"unrelated"),"utf8"),"keep");
      else assert.ok(!fs.existsSync(backup),mode);
      fs.unlinkSync(marker);
    }
  });
