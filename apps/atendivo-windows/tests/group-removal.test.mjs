import test from 'node:test';import assert from 'node:assert/strict';
import {GroupRemoval,normalizePhone} from '../agent/server/group-removal.mjs';

const number='5511912345678', pn=`${number}@s.whatsapp.net`, owner='5511999990000@s.whatsapp.net';
const untracked='120363000000000007@g.us';
const ownerLid='99881111@lid',targetLid='99881234@lid';
const ids={alpha:'120363000000000001@g.us',beta:'120363000000000002@g.us',personal:'120363000000000003@g.us',empty:'120363000000000004@g.us',lid:'120363000000000005@g.us',noadmin:'120363000000000006@g.us'};
const ownerPart=()=>({id:owner,admin:'admin'}), target=()=>({id:pn,phoneNumber:pn});
function fixture(){
 const groups={
  [ids.alpha]:{subject:'VCD + Alpha',participants:[ownerPart(),target()]},
  [ids.beta]:{subject:'VCD + Beta',participants:[ownerPart(),target()]},
  [ids.personal]:{subject:'Família',participants:[ownerPart(),target()]},
  [ids.empty]:{subject:'VCD + Sem participante',participants:[ownerPart(),{id:'5511888880000@s.whatsapp.net'}]},
  [ids.lid]:{subject:'VCD + Identidade pendente',participants:[ownerPart(),{id:'99887766@lid'}]},
  [ids.noadmin]:{subject:'VCD + Sem permissão',participants:[{id:owner,admin:null},target()]},
  [untracked]:{subject:'VCD + Grupo não marcado no Radar',participants:[{id:ownerLid,admin:'admin'},{id:targetLid}]}
 };
 let online=true;const removed=[];let messages=0;
 const mappings=new Map([[owner,ownerLid],[pn,targetLid]]),inverse=new Map([...mappings].map(([a,b])=>[b,a]));
 const socket={user:{id:owner},onWhatsApp:async()=>[{jid:pn,exists:true}],signalRepository:{lidMapping:{getLIDForPN:async id=>mappings.get(id)||'',getPNForLID:async id=>inverse.get(id)||''}},groupFetchAllParticipating:async()=>groups,
  groupMetadata:async id=>structuredClone(groups[id]),groupParticipantsUpdate:async(id,participants,action)=>{assert.equal(action,'remove');removed.push({id,participants});groups[id].participants=groups[id].participants.filter(p=>!participants.includes(p.id));return [{status:'200',jid:participants[0]}]},sendMessage:async()=>{messages++;throw Error('texto proibido');}};
 const bridge={socket,groupIds:new Map(Object.entries(ids).map(([i,j])=>[i,j])),reader:{cid:x=>x},ownerConnected:()=>online};
 return {groups,bridge,removed,get messages(){return messages;},set online(v){online=v;}};
}
async function finish(service,id){for(let i=0;i<30;i++){await new Promise(r=>setImmediate(r));const j=service.status(id);if(j.state!=='running')return j;}throw Error('job não finalizou');}

test('normaliza telefone internacional e rejeita valores incompletos ou ramais',()=>{assert.equal(normalizePhone('+55 (11) 91234-5678'),number);assert.throws(()=>normalizePhone('1191234'),/internacional/);assert.throws(()=>normalizePhone('5511912345678 ramal 4'),/sem nome ou ramal/);});
test('prévia inclui todos os grupos VCD+ da sessão, distingue admin e nunca altera participantes',async()=>{
 const f=fixture(),service=new GroupRemoval(f.bridge,{sleep:async()=>{}});const p=await service.preview('+55 11 91234-5678');
 assert.equal(p.matched,3);assert.deepEqual(p.groups.map(g=>g.id),[ids.alpha,ids.beta,untracked]);assert.equal(p.notAdmin,1);assert.equal(p.notFound,1);assert.equal(p.unverified,1);assert.equal(p.scope,6);assert.equal(f.removed.length,0);assert.equal(f.messages,0);assert.equal('phone' in p,false);assert.equal('targetJid' in p.groups[0],false);
});
test('prévia exige sessão ativa e recusa telefone sem perfil WhatsApp',async()=>{
 const f=fixture(),service=new GroupRemoval(f.bridge,{sleep:async()=>{}});f.online=false;await assert.rejects(service.preview(number),/Conecte o WhatsApp/);f.online=true;f.bridge.socket.onWhatsApp=async()=>[];await assert.rejects(service.preview(number),/não localizou/);assert.equal(f.removed.length,0);
});
test('execução exige última confirmação, seleção da prévia e aviso de identidade ambígua; não envia mensagens',async()=>{
 const f=fixture(),service=new GroupRemoval(f.bridge,{sleep:async()=>{}}),p=await service.preview(number);
 assert.throws(()=>service.start({planId:p.planId,groups:[ids.alpha],last4:'9999',acceptUnverified:true}),/últimos quatro/);
 assert.throws(()=>service.start({planId:p.planId,groups:[ids.personal],last4:'5678',acceptUnverified:true}),/não pertence/);
 assert.throws(()=>service.start({planId:p.planId,groups:[ids.alpha],last4:'5678'}),/participante não identificável/);
 const started=service.start({planId:p.planId,groups:[ids.alpha],last4:'5678',acceptUnverified:true}),result=await finish(service,started.id);
 assert.equal(result.state,'complete');assert.equal(result.done,1);assert.deepEqual(f.removed,[{id:ids.alpha,participants:[pn]}]);assert.equal(f.messages,0);assert.throws(()=>service.start({planId:p.planId,groups:[ids.alpha],last4:'5678',acceptUnverified:true}),/conferência expirou/);
});
test('execução revalida permissão de admin por grupo e mantém resultado parcial sem mexer no grupo perdido',async()=>{
 const f=fixture(),service=new GroupRemoval(f.bridge,{sleep:async()=>{}}),p=await service.preview(number);
 f.groups[ids.beta].participants=[{id:owner,admin:null},target()];
 const started=service.start({planId:p.planId,groups:[ids.alpha,ids.beta],last4:'5678',acceptUnverified:true}),result=await finish(service,started.id);
 assert.equal(result.state,'partial');assert.equal(result.done,2);assert.deepEqual(f.removed,[{id:ids.alpha,participants:[pn]}]);assert.match(result.results[1].message,/administradora/);assert.equal(f.messages,0);
});
test('resolve identificador LID confirmado do colaborador e do administrador sem ampliar o escopo',async()=>{
 const f=fixture(),service=new GroupRemoval(f.bridge,{sleep:async()=>{}}),p=await service.preview(number);
 const started=service.start({planId:p.planId,groups:[untracked],last4:'5678',acceptUnverified:true}),result=await finish(service,started.id);
 assert.equal(result.state,'complete');assert.equal(f.removed[0].id,untracked);assert.deepEqual(f.removed[0].participants,[targetLid]);assert.equal(f.messages,0);
});
test('desconexão entre prévia e execução interrompe sem chamar remoção',async()=>{
 const f=fixture(),service=new GroupRemoval(f.bridge,{sleep:async()=>{}}),p=await service.preview(number);f.online=false;
 const started=service.start({planId:p.planId,groups:[ids.alpha],last4:'5678',acceptUnverified:true}),result=await finish(service,started.id);
 assert.equal(result.state,'partial');assert.equal(result.results[0].ok,false);assert.match(result.results[0].message,/desconectado/);assert.equal(f.removed.length,0);assert.equal(f.messages,0);
});
test('se o colaborador já saiu entre a prévia e a execução, nenhuma ação é repetida',async()=>{
 const f=fixture(),service=new GroupRemoval(f.bridge,{sleep:async()=>{}}),p=await service.preview(number);f.groups[ids.alpha].participants=[ownerPart()];
 const started=service.start({planId:p.planId,groups:[ids.alpha],last4:'5678',acceptUnverified:true}),result=await finish(service,started.id);
 assert.equal(result.state,'partial');assert.match(result.results[0].message,/já não aparece/);assert.equal(f.removed.length,0);assert.equal(f.messages,0);
});
