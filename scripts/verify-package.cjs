const path = require("node:path");
const { listPackage } = require("@electron/asar");

// Fail before any installer is created if a new file matcher pulls in the workspace.
module.exports = async function verifyPackage({ appOutDir, electronPlatformName, packager }) {
  const resources = electronPlatformName === "darwin"
    ? path.join(appOutDir, packager.appInfo.productFilename + ".app", "Contents", "Resources")
    : path.join(appOutDir, "resources");
  const allowed = new Set(["dist", "electron", "server", "package.json", "node_modules"]);
  const roots = new Set(listPackage(path.join(resources, "app.asar"))
    .map(entry => entry.split(/[\\/]/).find(Boolean)));
  if (roots.size !== allowed.size || [...roots].some(root => !allowed.has(root))) {
    throw Error("Unexpected app.asar contents. Check the platform file filters before packaging.");
  }
  console.log("Verified app.asar contents:", [...roots].sort().join(", "));
};
