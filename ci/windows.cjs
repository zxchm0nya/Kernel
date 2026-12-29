const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

function metadata(env) {
  const {SIGN_ENDPOINT:Endpoint,SIGN_ACCOUNT:CodeSigningAccountName,SIGN_PROFILE:CertificateProfileName} = env;
  if (!/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/.test(Endpoint) ||
      ![CodeSigningAccountName,CertificateProfileName].every(s=>typeof s==="string" && /^[a-zA-Z0-9_-]{1,100}$/.test(s)) ||
      !env.SIGN_PUBLISHER || !env.SIGN_SUBJECT || !env.AZURE_CLIENT_SECRET ||
      ![env.AZURE_TENANT_ID,env.AZURE_CLIENT_ID].every(id=>/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)))
    throw Error("Trusted signing configuration required");
  return {Endpoint,CodeSigningAccountName,CertificateProfileName,ExcludeCredentials:[
    "ManagedIdentityCredential","WorkloadIdentityCredential","SharedTokenCacheCredential",
    "VisualStudioCredential","VisualStudioCodeCredential","AzureCliCredential",
    "AzurePowerShellCredential","AzureDeveloperCliCredential","InteractiveBrowserCredential"
  ]};
}

async function run() {
  const env = process.env;
  if (process.platform!=="win32" || env.GITHUB_REF!=="refs/heads/main" ||
      env.GITHUB_EVENT_NAME!=="workflow_dispatch" || env.GITHUB_REPOSITORY!=="zxchm0nya/Kernel")
    throw Error("Protected main release required");
  const info = metadata(env);
  const {KERNEL_SIGNTOOL:tool,KERNEL_DLIB:lib,AZURE_CLIENT_SECRET:credential}=env;
  delete env.AZURE_CLIENT_SECRET;
  if (![tool,lib].every(p=>path.isAbsolute(p)&&fs.lstatSync(p).isFile())) throw Error("Signing tools missing");
  const file = path.join(env.RUNNER_TEMP,"kernel-sign-tools","profile.json");
  fs.writeFileSync(file,JSON.stringify(info),{flag:"wx"});
  const {build,Platform}=require("electron-builder");
  const {build:options}=require("../package.json");
  const sign = async task=>{
    if (task.hash!=="sha256" || !fs.lstatSync(task.path).isFile()) throw Error("Unexpected signature request");
    execFileSync(tool,["sign","/fd","SHA256","/tr","http://timestamp.acs.microsoft.com","/td","SHA256",
      "/dlib",lib,"/dmdf",file,path.resolve(task.path)],{
      env:{...env,AZURE_CLIENT_SECRET:credential},stdio:"ignore",timeout:180000});
    execFileSync(tool,["verify","/pa","/all","/tw",path.resolve(task.path)],{stdio:"ignore",timeout:60000});
  };
  await build({targets:Platform.WINDOWS.createTarget("nsis"),publish:"never",
    config:{...options,forceCodeSigning:true,win:{...options.win,signtoolOptions:{
      publisherName:env.SIGN_PUBLISHER,signingHashAlgorithms:["sha256"],sign
    }},nsis:{...options.nsis,artifactName:"Kernel-Setup.exe"}}});
}

module.exports={metadata};
if (require.main===module) run().catch(()=>{console.error("Trusted Windows build failed");process.exitCode=1;});
