import {mkdirSync} from 'node:fs';import {resolve,join} from 'node:path';import {homedir} from 'node:os';
import {Store} from './store.mjs';import {Bridge} from './whatsapp.mjs';import {aiConfig} from './ai.mjs';import {api,engine} from './http.mjs';import {PERIOD} from './rules.mjs';
process.umask(0o077);
const token=process.env.ATENDIVO_TOKEN;
if(!token||token.length<32){console.error('Atendivo: configure o token privado da estação antes de iniciar.');process.exit(2);}
const dir=resolve(process.env.ATENDIVO_DATA||join(homedir(),'.local','share','atendivo'));mkdirSync(dir,{recursive:true,mode:0o700});
const profile=process.env.ATENDIVO_PROFILE||'';
const macLocal=profile==='mac-local';
const vps=profile==='vps-vcd-local'||macLocal;
const port=Number(process.env.ATENDIVO_PORT||47831);
if(!Number.isInteger(port)||port<0||port>65535){console.error('Atendivo: porta local inválida.');process.exit(2);}
const store=new Store(join(dir,vps?'radar-vcd.sqlite':'radar.sqlite')),bridge=new Bridge(store);
let cfg;if(vps){const {VcdReader,localOnly}=await import('./vps.mjs');bridge.reader=new VcdReader(store);cfg=localOnly;}else{cfg=aiConfig();}
const runner=engine(store,bridge,cfg);
let ingestTimer;bridge.onIngest=()=>{clearTimeout(ingestTimer);ingestTimer=setTimeout(()=>runner.tick({ai:false}).catch(()=>console.error('Ciclo local incompleto; consultar estado da estação.')),1200);ingestTimer.unref?.();};
const srv=api({store,bridge,cfg,runner,token,port});
srv.listen(port,'127.0.0.1',()=>{
  const actual=srv.address()?.port;
  console.log(`READY ${actual}`);
  if(!macLocal||store.meta('monitorEnabled')==='1')bridge.resume();
});
const timer=setInterval(()=>runner.tick().catch(()=>console.error('Ciclo incompleto; consultar estado da estação.')),PERIOD);
runner.tick({ai:false}).catch(()=>console.error('Ciclo inicial incompleto; consultar estado da estação.'));
const inventory=setInterval(()=>bridge.groups().catch(()=>{}),60*60*1000);
let closing=false;
const shutdown=()=>{if(closing)return;closing=true;clearInterval(timer);clearInterval(inventory);clearTimeout(ingestTimer);bridge.stop();srv.close(()=>process.exit(0));setTimeout(()=>process.exit(0),2500).unref();};
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,shutdown);
if(process.send)process.on('message',message=>{if(message==='shutdown')shutdown();});
