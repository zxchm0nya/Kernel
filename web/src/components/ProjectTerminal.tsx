import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

export default function ProjectTerminal({cwd}: {cwd: string}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const desktop = window.forgeDesktop;
    if (!desktop || !host.current) return;
    const id = crypto.randomUUID();
    const term = new Terminal({fontFamily:"Consolas, monospace", fontSize:15, cursorBlink:true,
      theme:{background:"#121316", foreground:"#e0e3eb"}});
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    fit.fit();
    const off = desktop.onTerminalOutput((key, text) => { if (key === id) term.write(text); });
    let alive = true;
    desktop.startTerminal(id,cwd,term.cols,term.rows).then(() => {
      if (alive) term.focus();
      else desktop.terminalInput(id,null);
    }).catch(err => { if (alive) term.writeln(String(err)); });
    term.onData(data => desktop.terminalInput(id,data));
    term.onResize(({cols,rows}) => desktop.terminalInput(id,cols,rows));
    const observer = new ResizeObserver(() => { if (host.current?.clientWidth) fit.fit(); });
    observer.observe(host.current);
    return () => {
      alive = false;
      observer.disconnect();
      off();
      desktop.terminalInput(id,null);
      term.dispose();
    };
  }, [cwd]);
  return <div className="project-terminal" ref={host}>{!window.forgeDesktop && "Терминал доступен в настольном Kernel"}</div>;
}
