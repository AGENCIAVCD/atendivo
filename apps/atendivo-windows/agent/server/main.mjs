import makeSocket,{fetchLatestWaWebVersion} from '@whiskeysockets/baileys';
import {fileURLToPath} from 'node:url';
import {MediaProcessor,ConversationScanner} from './media.mjs';
import {mkdirSync} from 'node:fs';import {resolve,join} from 'node:path';import {homedir} from 'node:os';
import {Store} from './store.mjs';import {Bridge} from './whatsapp.mjs';import {aiConfig} from './ai.mjs';import {api,engine} from './http.mjs';import {PERIOD} from './rules.mjs';
import {GroupRemoval} from './group-removal.mjs';
process.umask(0o077);
const token=process.env.ATENDIVO_TOKEN;
if(!token||token.length<32){console.error('Atendivo: configure o token privado da estação antes de iniciar.');process.exit(2);}
const dir=resolve(process.env.ATENDIVO_DATA||join(homedir(),'.local','share','atendivo'));mkdirSync(dir,{recursive:true,mode:0o700});
const profile=process.env.ATENDIVO_PROFILE||'';
const macLocal=profile==='mac-local';
const vps=profile==='vps-vcd-local'||macLocal;
const port=Number(process.env.ATENDIVO_PORT||47831);
if(!Number.isInteger(port)||port<0||port>65535){console.error('Atendivo: porta local inválida.');process.exit(2);}
// Match the current WhatsApp Web protocol without sending any account data.
let socketVersion=[2,3000,1056633114];
const socketFactory=macLocal?options=>makeSocket({...options,version:socketVersion}):undefined;
// Open the local API first; WhatsApp version discovery must never block the app's startup.
const protocolReady=macLocal?fetchLatestWaWebVersion({signal:AbortSignal.timeout(5000)}).then(latest=>{
 if(latest.isLatest&&latest.version?.length===3&&latest.version.every(Number.isSafeInteger))socketVersion=latest.version;
}).catch(()=>{}):Promise.resolve();
const store=new Store(join(dir,vps?'radar-vcd.sqlite':'radar.sqlite')),bridge=new Bridge(store,socketFactory);
let cfg;if(vps){const {VcdReader,localOnly}=await import('./vps.mjs');bridge.reader=new VcdReader(store);cfg=localOnly;}else{cfg=aiConfig();}
const runner=engine(store,bridge,cfg);
const groupRemoval=new GroupRemoval(bridge);
const media=macLocal?new MediaProcessor(store,bridge,{python:join(homedir(),'Library/Application Support/Atendivo Mac/Fala/runtime/bin/python'),script:fileURLToPath(new URL('../../fala/scanner.py',import.meta.url))}):null;
const history=macLocal?new ConversationScanner(store,bridge):null;
bridge.resumeHeld=()=>media?.resumeHeld();
bridge.scanMedia=()=>{history?.pump().catch(()=>store.meta('historyWorkerErrorAt',Date.now()));media?.pump().catch(()=>store.meta('mediaWorkerErrorAt',Date.now()));};
const mediaTimer=macLocal?setInterval(()=>bridge.scanMedia(),3000):null;
let ingestTimer;bridge.onIngest=()=>{clearTimeout(ingestTimer);ingestTimer=setTimeout(()=>runner.tick({ai:false}).catch(()=>console.error('Ciclo local incompleto; consultar estado da estação.')),1200);ingestTimer.unref?.();};
const srv=api({store,bridge,cfg,runner,groupRemoval,token,port});
srv.listen(port,'127.0.0.1',async()=>{
  const actual=srv.address()?.port;
  console.log(`READY ${actual}`);
  await protocolReady;
  if(!macLocal||store.meta('monitorEnabled')==='1')bridge.resume();
});
const timer=setInterval(()=>runner.tick().catch(()=>console.error('Ciclo incompleto; consultar estado da estação.')),PERIOD);
runner.tick({ai:false}).catch(()=>console.error('Ciclo inicial incompleto; consultar estado da estação.'));
const inventory=setInterval(()=>bridge.groups().catch(()=>{}),60*60*1000);
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{clearInterval(timer);clearInterval(inventory);clearInterval(mediaTimer);media?.stop();history?.stop();clearTimeout(ingestTimer);bridge.stop();srv.close(()=>process.exit(0));setTimeout(()=>process.exit(0),2500).unref();});
