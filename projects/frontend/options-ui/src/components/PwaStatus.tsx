import React,{useEffect,useState} from 'react';
type InstallPrompt=Event & {prompt:()=>Promise<void>;userChoice:Promise<{outcome:string}>};
/** `context="access"` (v2-bui-pantalla-acceso, ACX-07): en el acceso se omite solo la banda genérica «con conexión»;
 * el aviso sin conexión y la instalación disponible se conservan. Por defecto, el comportamiento de las vistas autenticadas. */
export function PwaStatus({context='app'}:{context?:'app'|'access'}={}){
 const [online,setOnline]=useState(()=>navigator.onLine);
 const [prompt,setPrompt]=useState<InstallPrompt|null>(null);
 const [installed,setInstalled]=useState(()=>window.matchMedia?.('(display-mode: standalone)').matches??false);
 useEffect(()=>{
  const update=()=>setOnline(navigator.onLine);
  const offer=(event:Event)=>{event.preventDefault();setPrompt(event as InstallPrompt);};
  const done=()=>{setInstalled(true);setPrompt(null);};
  window.addEventListener('online',update);window.addEventListener('offline',update);
  window.addEventListener('beforeinstallprompt',offer);window.addEventListener('appinstalled',done);
  return()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);window.removeEventListener('beforeinstallprompt',offer);window.removeEventListener('appinstalled',done);};
 },[]);
 if(context==='access'&&online&&!prompt)return null;
 return <div className="border-b border-ss-border bg-ss-nav px-4 py-2 text-xs text-ss-muted" aria-label="Estado de la aplicación"><div className="flex flex-wrap items-center justify-between gap-2">
  <span role="status">{online?'Con conexión · datos sujetos a disponibilidad del proveedor':'Sin conexión · datos visibles pueden estar desactualizados. Cotizaciones, cuentas y órdenes no disponibles.'}</span>
  {installed?<span>SIXSEVEN instalada</span>:prompt?<button className="rounded border border-ss-brand px-3 py-1 text-ss-brand" onClick={async()=>{await prompt.prompt();await prompt.userChoice;setPrompt(null);}}>Instalar SIXSEVEN</button>:<span className="text-ss-subtle">Instalar desde el menú del navegador cuando esté disponible</span>}
 </div></div>;
}
