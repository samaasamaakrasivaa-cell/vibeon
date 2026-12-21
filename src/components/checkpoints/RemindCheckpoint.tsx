"use client";
import {useState} from "react";
export function RemindCheckpoint({id,en,remind}:{id:string;en:boolean;remind:(id:string)=>Promise<boolean>}) {
  const [status,setStatus] = useState<"idle"|"pending"|"saved"|"error">("idle");
  async function send(){
    setStatus("pending");
    try{setStatus(await remind(id)?"saved":"error");}catch{setStatus("error");}
  }
  return <div>
    <button className="btn tinted sm" disabled={status==="pending" || status==="saved"} onClick={()=>void send()}>
      {status==="saved" ? en?"Reminder scheduled":"Напоминание запланировано" : en?"Remind":"Напомнить"}
    </button>
    {status==="error" && <p role="alert" className="small">{en?"Check the assignment and reminder settings.":"Проверьте назначение и настройку напоминаний."}</p>}
  </div>;
}
