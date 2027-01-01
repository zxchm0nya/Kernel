import {useEffect,useState} from "react";
import {api} from "../api";

export function useBasaltStatus(active:boolean) {
  const [message,setMessage] = useState("");
  useEffect(()=>{
    setMessage("");
    if (!active) return;
    let disposed = false;
    let timer:number;
    const poll = async () => {
      const state = await api.basaltStatus().catch(()=>null);
      if (disposed) return;
      setMessage(state?.status || "");
      timer = window.setTimeout(poll,2500);
    };
    void poll();
    return ()=>{disposed=true;window.clearTimeout(timer);};
  },[active]);
  return active ? message : "";
}
