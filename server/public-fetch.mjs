import {lookup} from "node:dns";
import {isIP} from "node:net";
import ipaddr from "ipaddr.js";
import {Agent} from "undici";

export function publicAddress(address) {
  if (!isIP(address)) return false;
  const ip=ipaddr.parse(address);
  if (ip.kind()==="ipv6" && (ip.parts[0]&0xe000)!==0x2000) return false;
  return ip.range()==="unicast";
}

function denied() { return Error("Для веб-поиска требуется публичный HTTP(S)-адрес"); }

// Check all answers at socket creation, returning only the already checked
// addresses to net.connect. There is no second lookup between check and use.
export function checkedLookup(host,options,callback,resolve=lookup) {
  resolve(host,{all:true,verbatim:true},(error,list)=>{
    if (error) return callback(error);
    if (!list.length || list.some(item=>!publicAddress(item.address))) return callback(denied());
    const matches=options.family ? list.filter(item=>item.family===options.family) : list;
    if (!matches.length) return callback(denied());
    if (options.all) callback(null,matches);
    else callback(null,matches[0].address,matches[0].family);
  });
}
const dispatcher=new Agent({connect:{lookup:checkedLookup}});
export async function publicFetch(input,options={}) {
  let url=new URL(input);
  for (let hop=0;hop<6;hop++) {
    const host=url.hostname.replace(/^\[|\]$/g,"").replace(/\.$/,"");
    if (!["http:","https:"].includes(url.protocol) || url.username || url.password ||
        (isIP(host) ? !publicAddress(host) : !host.includes(".") || /\.(?:localhost|local|internal|home|lan)$/i.test(host)))
      throw denied();
    const response=await fetch(url,{...options,dispatcher,redirect:"manual",credentials:"omit"});
    if (![301,302,303,307,308].includes(response.status)) return response;
    await response.body?.cancel();
    const next=response.headers.get("location");
    if (!next || options.redirect==="error" || options.body || (options.method && options.method!=="GET")) throw denied();
    const redirect=new URL(next,url);
    if (url.protocol==="https:" && redirect.protocol!=="https:") throw denied();
    url=redirect;
  }
  throw Error("Слишком много перенаправлений");
}
