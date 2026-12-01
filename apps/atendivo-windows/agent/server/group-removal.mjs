import {randomUUID} from 'node:crypto';

const normJid=x=>typeof x==='string'?x.replace(/:\d+@/,'@'):'';
const jidPhone=x=>/^\d{6,15}@s\.whatsapp\.net$/.test(normJid(x))?normJid(x).slice(0,-15):'';
const fail=(message,code=400)=>Object.assign(Error(message),{code});
export function normalizePhone(value){
 if(typeof value!=='string'||value.length>40)throw fail('Informe um telefone válido com código do país.');
 if(!/^[+\d\s().-]+$/.test(value.trim()))throw fail('Informe o telefone sem nome ou ramal.');
 const digits=value.replace(/\D/g,'');
 if(digits.length<10||digits.length>15)throw fail('Use o telefone internacional, com código do país.');
 return digits;
}
const phoneValue=x=>jidPhone(x)||((typeof x==='string'&&/^\+?[\d\s().-]+$/.test(x)&&x.replace(/\D/g,'').length>=10&&x.replace(/\D/g,'').length<=15)?x.replace(/\D/g,''):'');
const participantPhones=p=>[p?.phoneNumber,p?.id,p?.jid].map(phoneValue).filter(Boolean);
const isAdmin=p=>p?.admin==='admin'||p?.admin==='superadmin'||p?.isAdmin===true||p?.isSuperAdmin===true;
async function sameIdentity(a,b,reader,mapping){
 const A=[a?.id,a?.lid,a?.phoneNumber].map(normJid).filter(Boolean), B=[b?.id,b?.lid,b?.phoneNumber].map(normJid).filter(Boolean);
 if(A.some(x=>B.includes(x)))return true;
 const expand=async rows=>{const out=new Set(rows);for(const j of rows){try{if(reader?.cid)out.add(reader.cid(j));}catch{}try{const paired=/@lid$/.test(j)?await mapping?.getPNForLID?.(j):/@s\.whatsapp\.net$/.test(j)?await mapping?.getLIDForPN?.(j):'';if(paired){out.add(normJid(paired));try{if(reader?.cid)out.add(reader.cid(paired));}catch{}}}catch{}}return out;};
 const [left,right]=await Promise.all([expand(A),expand(B)]);return [...left].some(x=>right.has(x));
}
async function connectedAdmin(participants,user,reader,mapping){for(const p of participants)if(isAdmin(p)&&await sameIdentity(p,user,reader,mapping))return true;return false;}
export class GroupRemoval{
 constructor(bridge,{now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){this.bridge=bridge;this.now=now;this.sleep=sleep;this.plans=new Map();this.jobs=new Map();}
 async preview(value){
  const digits=normalizePhone(value),b=this.bridge;
  if(!b.ownerConnected())throw fail('Conecte o WhatsApp do Atendivo antes da conferência.',409);
  const socket=b.socket;
  let lookup;try{lookup=await socket.onWhatsApp(digits);}catch{throw fail('Não foi possível consultar o telefone no WhatsApp. Tente novamente.',503);}
  const found=(lookup||[]).filter(x=>x?.exists&&/^\d{6,15}@s\.whatsapp\.net$/.test(normJid(x.jid)));
  if(found.length!==1)throw fail(found.length?'O telefone corresponde a mais de um perfil. Confira o número.':'O WhatsApp não localizou esse telefone.',409);
  const pn=normJid(found[0].jid);let lid='';try{lid=await socket.signalRepository?.lidMapping?.getLIDForPN?.(pn)||'';}catch{}
  let meta;try{meta=await socket.groupFetchAllParticipating();}catch{throw fail('Não foi possível atualizar a lista de grupos. Nenhuma alteração foi feita.',503);}
  if(!b.ownerConnected())throw fail('A conexão mudou durante a conferência. Atualize a tela e tente novamente.',409);
  const groups=[];let notAdmin=0,notFound=0,unknown=0;
  const participating=Object.entries(meta||{}).filter(([jid,g])=>/@g\.us$/.test(normJid(jid))&&/^VCD \+ \S/u.test(g?.subject||''));
  for(const [rawJid,g] of participating){const jid=normJid(rawJid);
   if(!g)continue;
   const parts=Array.isArray(g.participants)?g.participants:[];
   if(!await connectedAdmin(parts,socket.user,b.reader,socket.signalRepository?.lidMapping)){notAdmin++;continue;}
   const matches=parts.filter(p=>participantPhones(p).includes(digits)||(lid&&normJid(p.id)===normJid(lid))||normJid(p.id)===pn);
   if(matches.length===1)groups.push({id:normJid(jid),name:String(g.subject).slice(0,100),targetJid:normJid(matches[0].id)});
   else if(matches.length>1)unknown++;
   else if(parts.some(p=>/@lid$/.test(normJid(p?.id))&&!p?.phoneNumber))unknown++;
   else notFound++;
  }
  groups.sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
  const planId=randomUUID(),expiresAt=this.now()+5*60_000;
  this.plans.set(planId,{digits,pn,lid,groups,unverified:unknown,expiresAt,state:'ready'});
  const expiry=setTimeout(()=>this.plans.delete(planId),5*60_000);expiry.unref?.();
  this.sweep();
  return {planId,expiresAt,phoneLast4:digits.slice(-4),groups:groups.map(({id,name})=>({id,name})),matched:groups.length,notAdmin,notFound,unverified:unknown,scope:participating.length};
 }
 sweep(){const now=this.now();for(const [id,p] of this.plans)if(p.expiresAt<now||p.state!=='ready')this.plans.delete(id);for(const [id,j] of this.jobs)if(j.expiresAt<now)this.jobs.delete(id);}
 start({planId,groups,last4,acceptUnverified=false}){
  this.sweep();const p=this.plans.get(planId);
  if(!p||p.state!=='ready')throw fail('A conferência expirou; faça uma nova busca.',409);
  if(typeof last4!=='string'||last4!==p.digits.slice(-4))throw fail('Digite os últimos quatro dígitos do telefone para confirmar.',409);
  if(!Array.isArray(groups)||!groups.length||groups.length>100||new Set(groups).size!==groups.length)throw fail('Selecione pelo menos um grupo válido.',400);
  const allowed=new Map(p.groups.map(g=>[g.id,g]));if(groups.some(id=>!allowed.has(id)))throw fail('A lista selecionada não pertence à conferência atual.',409);
  if(p.unverified&&!acceptUnverified)throw fail('Confirme que grupos com participante não identificável ficarão fora desta remoção.',409);
  p.state='running';const id=randomUUID(),job={id,state:'running',done:0,total:groups.length,results:[],startedAt:this.now(),expiresAt:this.now()+30*60_000};
  this.jobs.set(id,job);const expiry=setTimeout(()=>this.jobs.delete(id),30*60_000);expiry.unref?.();void this.run(p,job,groups.map(g=>allowed.get(g)));
  return this.status(id);
 }
 async run(plan,job,groups){
  for(const item of groups){
   try{
    if(!this.bridge.ownerConnected())throw fail('WhatsApp desconectado; restante preservado.',409);
    const g=await this.bridge.socket.groupMetadata(item.id);
    if(!/^VCD \+ \S/u.test(g?.subject||'')||g.subject!==item.name)throw fail('O nome/escopo do grupo mudou; conferência necessária.',409);
    if(!await connectedAdmin(g.participants||[],this.bridge.socket.user,this.bridge.reader,this.bridge.socket.signalRepository?.lidMapping))throw fail('A conta não é mais administradora.',409);
    const matches=(g.participants||[]).filter(p=>participantPhones(p).includes(plan.digits)||(plan.lid&&normJid(p.id)===normJid(plan.lid))||normJid(p.id)===plan.pn);
    if(matches.length!==1)throw fail(matches.length?'Identidade ambígua; nenhuma remoção feita.':'O telefone já não aparece no grupo.',409);
    const targetId=normJid(matches[0].id),action=await this.bridge.socket.groupParticipantsUpdate(item.id,[targetId],'remove');
    const acknowledgement=Array.isArray(action)?action.find(row=>normJid(row?.jid)===targetId):null;
    if(!acknowledgement||String(acknowledgement.status)!=='200')throw fail('O WhatsApp não confirmou a solicitação de remoção.',409);
    const verify=await this.bridge.socket.groupMetadata(item.id);
    const remains=(verify.participants||[]).some(p=>participantPhones(p).includes(plan.digits)||(plan.lid&&normJid(p.id)===normJid(plan.lid))||normJid(p.id)===plan.pn);
    job.results.push({group:item.name,ok:!remains,status:remains?'pendente_de_confirmacao':'removido',message:remains?'O WhatsApp não confirmou a saída após a atualização.':'A saída foi confirmada na lista atual de participantes.'});
   }catch(e){job.results.push({group:item.name,ok:false,status:'falhou',message:String(e?.message||'Falha sem detalhe.').slice(0,180)});}
   job.done=job.results.length;
   if(job.done<job.total)await this.sleep(350);
  }
  job.state=job.results.every(x=>x.ok)?'complete':'partial';job.finishedAt=this.now();plan.state='used';job.expiresAt=this.now()+30*60_000;
 }
 status(id){this.sweep();const j=this.jobs.get(id);if(!j)throw fail('Execução não localizada ou expirada.',404);return {...j,results:j.results.map(x=>({...x}))};}
}
