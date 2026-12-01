import test from 'node:test';import assert from 'node:assert/strict';import {randomBytes} from 'node:crypto';
import {Store} from '../agent/server/store.mjs';import {api} from '../agent/server/http.mjs';import {GroupRemoval} from '../agent/server/group-removal.mjs';

test('API protege prévia e execução com token e retorna estado verificado por grupo',async()=>{
 const store=new Store(),token=randomBytes(32).toString('hex'),jid='120363000000000001@g.us',phone='5511912345678',target=`${phone}@s.whatsapp.net`,owner='5511999990000@s.whatsapp.net';
 const group={subject:'VCD + Cliente',participants:[{id:owner,admin:'admin'},{id:target,phoneNumber:target}]};let removed=0,messages=0;
 const socket={user:{id:owner},onWhatsApp:async()=>[{jid:target,exists:true}],groupFetchAllParticipating:async()=>({[jid]:group}),groupMetadata:async()=>structuredClone(group),groupParticipantsUpdate:async(id,ids,action)=>{removed++;assert.equal(id,jid);assert.deepEqual(ids,[target]);assert.equal(action,'remove');group.participants=[];return[{status:'200',jid:target}];},sendMessage:async()=>{messages++;throw Error('não enviar');}};
 const bridge={state:'online',socket,groupIds:new Map([['hash',jid]]),reader:{cid:x=>x},ownerConnected:()=>true,status:()=>({state:'online'}),getQR:()=>null};const service=new GroupRemoval(bridge,{sleep:async()=>{}}),cfg={enabled:false},runner={status:()=>({state:'idle'})};
 const srv=api({store,bridge,cfg,runner,groupRemoval:service,token,port:0});await new Promise((resolve,reject)=>{srv.once('error',reject);srv.listen(0,'127.0.0.1',resolve);});const base=`http://127.0.0.1:${srv.address().port}`;
 const request=(path,{method='GET',body,auth=true}={})=>fetch(base+path,{method,headers:{...(auth?{Authorization:`Bearer ${token}`} :{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 try{
  assert.equal((await request('/api/group-removal/preview',{method:'POST',body:{phone},auth:false})).status,401);
  assert.equal((await request('/api/group-removal/preview',{method:'POST',body:{phone,extra:'x'}})).status,400);
  const previewResponse=await request('/api/group-removal/preview',{method:'POST',body:{phone}});assert.equal(previewResponse.status,200);const preview=await previewResponse.json();assert.equal(preview.matched,1);assert.equal(removed,0);
  assert.equal((await request('/api/group-removal/execute',{method:'POST',body:{planId:preview.planId,groups:[jid],last4:'0000'}})).status,409);assert.equal(removed,0);
  const startedResponse=await request('/api/group-removal/execute',{method:'POST',body:{planId:preview.planId,groups:[jid],last4:'5678'}});assert.equal(startedResponse.status,202);const started=await startedResponse.json();
  let status;for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,5));const response=await request(`/api/group-removal/jobs/${started.id}`);assert.equal(response.status,200);status=await response.json();if(status.state!=='running')break;}
  assert.equal(status.state,'complete');assert.equal(status.results[0].status,'removido');assert.equal(removed,1);assert.equal(messages,0);
  assert.equal((await request('/api/group-removal/jobs/invalid')).status,404);
 }finally{await new Promise(resolve=>srv.close(resolve));store.close();}
});
