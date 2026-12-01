import {createServer} from 'node:http';
import {timingSafeEqual,createHash} from 'node:crypto';
import {enrich} from './ai.mjs';
const releaseVersion=process.env.ATENDIVO_VERSION||'2.10';
const releaseBuild=process.env.ATENDIVO_BUILD||'21';
export function engine(store,bridge,cfg) {
 let busy=false,queued=false,scheduled=null;
 let progress={state:'idle',startedAt:0,completedAt:0,error:null};
 const schedule=()=>{if(!busy&&!scheduled&&queued)scheduled=setImmediate(()=>{scheduled=null;tick({ai:false,full:true}).catch(()=>{});});};
 async function tick({ai=true,full=false}={}) {
  if(busy)return false;busy=true;if(full)queued=false;
  progress={...progress,state:'running',startedAt:Date.now(),error:null};
  try{if(full)store.db.exec("UPDATE chats SET dirty=1 WHERE category='work' AND watch=1");if(ai)await enrich(store,cfg);store.scan();bridge.scanMedia?.();progress={...progress,state:'complete',completedAt:Date.now()};return true;}
  catch(e){progress={...progress,state:'error',error:'A revisão local falhou; a fila foi preservada.'};throw e;}
  finally{busy=false;schedule();}
 }
 return {tick,status:()=>({...progress,queued}),request:()=>{queued=true;schedule();return {...progress,queued:true};}};
}
const hash=s=>createHash('sha256').update(s).digest();
const fail=(code,msg)=>Object.assign(Error(msg),{code});
async function json(req){let buf='';for await (const part of req){buf+=part;if(buf.length>2048)throw fail(413,'Corpo muito grande.');}
  try{return JSON.parse(buf||'{}');}catch{throw fail(400,'JSON inválido.');}}
export function api({store,bridge,cfg,token,runner,groupRemoval,port=47831}) {
  if(!token||token.length<32)throw Error('Defina ATENDIVO_TOKEN (mínimo: 32 caracteres) no servidor.');
  const srv=createServer(async(req,res)=>{
    const out=(n,data)=>{res.writeHead(n,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'"});res.end(JSON.stringify(data));};
    try{
      const localPort=port||srv.address()?.port;
      if(req.headers.host!=='127.0.0.1:'+localPort)throw fail(403,'Host não reconhecido.');
      const origin=req.headers.origin;
      if(origin&&!/^chrome-extension:\/\/[a-p]{32}$/.test(origin))throw fail(403,'Origem não reconhecida.');
      if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');}
      if(req.method==='OPTIONS'){res.setHeader('Access-Control-Allow-Headers','authorization, content-type');res.setHeader('Access-Control-Allow-Methods','GET, POST');return out(200,{ok:true});}
      const path=req.url,method=req.method;
      if(path==='/health'&&method==='GET')return out(200,{service:'atendivo',version:1,build:releaseBuild});
      if(!timingSafeEqual(hash(req.headers.authorization||''),hash('Bearer '+token)))throw fail(401,'Token da estação inválido.');
      if(method==='GET'){
        if(path==='/api/state')return out(200,{...store.snapshot(),scan:runner.status?.()||null,release:{version:releaseVersion,build:releaseBuild},alerts:{selfEnabled:false},connection:bridge.status(),monitoring:{enabled:store.meta('monitorEnabled')==='1'},ai:{enabled:cfg.enabled,provider:cfg.enabled?cfg.provider:'off',status:store.meta('aiStatus')||'idle'},ingest:store.meta('ingestStatus')||'ok'});
        if(path==='/api/team')return out(200,store.teamList());
        if(path==='/api/qr')return out(200,{state:bridge.state,qr:bridge.getQR()});
        const removalJob=path.match(/^\/api\/group-removal\/jobs\/([a-f0-9-]{36})$/);
        if(removalJob&&groupRemoval)return out(200,groupRemoval.status(removalJob[1]));
        if(path==='/api/alerts'){const now=Date.now(), ids=store.db.prepare("SELECT x.id FROM cases x JOIN chats c ON x.chat=c.id LEFT JOIN local_decisions d ON d.case_id=x.id WHERE c.category='work' AND c.watch=1 AND x.done=0 AND x.active=1 AND x.type IN ('reply','promise','blocker') AND x.ready<=? AND coalesce(d.mode,'')!='resolvido' AND coalesce(d.until,0)<=? ORDER BY x.ready").all(now,now).map(x=>x.id);return out(200,{ids});}
        const m=path.match(/^\/api\/chats\/([a-f0-9]{32})$/);if(m){if(!store.db.prepare('SELECT 1 FROM chats WHERE id=?').get(m[1]))throw fail(404,'Conversa não localizada.');return out(200,{messages:store.detail(m[1])});}
      }
      if(method==='POST'){
        if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw fail(415,'Envie JSON.');
        const body=await json(req);
        if(!body||Array.isArray(body)||typeof body!=='object')throw fail(400,'Pedido inválido.');
        const only=(...keys)=>{if(Object.keys(body).some(k=>!keys.includes(k)))throw fail(400,'Campo não reconhecido.');};
        if(path==='/api/group-removal/preview'){
          if(!groupRemoval)throw fail(503,'A remoção em lote não está disponível nesta estação.');
          only('phone');if(typeof body.phone!=='string')throw fail(400,'Informe o telefone internacional.');
          try{return out(200,await groupRemoval.preview(body.phone));}catch(e){throw fail(Number.isInteger(e.code)?e.code:409,e.message||'Não foi possível conferir os grupos.');}
        }
        if(path==='/api/group-removal/execute'){
          if(!groupRemoval)throw fail(503,'A remoção em lote não está disponível nesta estação.');
          only('planId','groups','last4','acceptUnverified');
          if(typeof body.planId!=='string'||!/^([a-f0-9]{8})(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(body.planId)||!Array.isArray(body.groups)||typeof body.last4!=='string'||(body.acceptUnverified!==undefined&&typeof body.acceptUnverified!=='boolean'))throw fail(400,'Confirmação de remoção inválida.');
          try{return out(202,groupRemoval.start(body));}catch(e){throw fail(Number.isInteger(e.code)?e.code:409,e.message||'Não foi possível iniciar a remoção.');}
        }
        if(path==='/api/team/save'){
          only('id','name','sender');try{store.saveTeam(body);}catch(e){throw fail(400,e.message);}store.scan();return out(200,store.teamList());
        }
        const removeMember=path.match(/^\/api\/team\/([a-f0-9]{32})\/remove$/);
        if(removeMember){only();if(!store.removeTeam(removeMember[1]))throw fail(404,'Colaborador não localizado.');store.scan();return out(200,store.teamList());}
        if(path==='/api/monitor'){only('enabled');if(typeof body.enabled!=='boolean')throw fail(400,'Escolha inválida.');store.meta('monitorEnabled',body.enabled?'1':'0');if(body.enabled){if(typeof bridge.pair==='function')bridge.pair();else bridge.connect();}else bridge.stop();return out(200,{enabled:body.enabled});}
        if(path==='/api/pair'){only('renew');if(body.renew!==undefined&&typeof body.renew!=='boolean')throw fail(400,'Escolha inválida.');if(body.renew && ['qr','error','idle'].includes(bridge.state)&&typeof bridge.stop==='function')bridge.stop();if(typeof bridge.pair==='function')bridge.pair();else bridge.connect();return out(202,{state:bridge.state});}
        if(path==='/api/scan'){only();bridge.resumeHeld?.();if(runner.request)return out(202,{accepted:true,scan:runner.request()});const ok=await runner.tick({ai:false});return out(ok?200:202,{scheduled:!ok});}
        const person=path.match(/^\/api\/participants\/([a-f0-9]{32})\/role$/);
        if(person){only('role','scope');if(!['agency','client','unknown'].includes(body.role)||(body.scope!==undefined&&body.scope!=='*'&&!/^[a-f0-9]{32}$/.test(body.scope)))throw fail(400,'Papel inválido.');store.setParticipantRole(person[1],body.role,body.scope||'*');store.scan();return out(200,{ok:true});}
        let m=path.match(/^\/api\/chats\/([a-f0-9]{32})\/(category|ai|watch)$/);
        if(m&&m[2]==='category'){only('category');if(!['work','personal','review','auto'].includes(body.category))throw fail(400,'Categoria inválida.');if(!store.setCategory(m[1],body.category))throw fail(404,'Conversa não localizada.');store.scan();return out(200,{ok:true});}
        if(m&&m[2]==='watch'){only('enabled');if(typeof body.enabled!=='boolean')throw fail(400,'Escolha inválida.');if(!store.watch(m[1],body.enabled))throw fail(409,'Escolha um grupo profissional.');store.scan();return out(200,{ok:true});}
        if(m&&m[2]==='ai'){only('enabled');if(typeof body.enabled!=='boolean'||(!cfg.enabled&&body.enabled))throw fail(400,'Provedor de IA não configurado.');
          if(!store.allowAI(m[1],body.enabled))throw fail(409,'Primeiro confirme a categoria Profissional.');store.meta('aiSince:'+m[1],Date.now());return out(200,{ok:true});}
        const author=path.match(/^\/api\/cases\/([a-f0-9]{32})\/author$/);
        if(author){
          only('role');if(!['agency','client'].includes(body.role))throw fail(400,'Papel inválido.');
          const row=store.db.prepare("SELECT x.chat,m.sender,m.mine FROM cases x JOIN msgs m ON m.chat=x.chat AND m.id=x.mid JOIN chats c ON c.id=x.chat WHERE x.id=? AND x.active=1 AND c.category='work' AND c.watch=1").get(author[1]);
          if(!row)throw fail(404,'Assunto não localizado.');
          if(row.mine||!/^[a-f0-9]{32}$/.test(row.sender))throw fail(409,'Autoria não editável.');
          store.setParticipantRole(row.sender,body.role,body.role==='agency'?'*':row.chat,'confirmed_in_app');store.scan();return out(200,{ok:true});
        }
        m=path.match(/^\/api\/cases\/([a-f0-9]{32})\/decision$/);
        if(m){only('mode');if(!['adiado','resolvido','limpar'].includes(body.mode))throw fail(400,'Decisão inválida.');if(!store.decide(m[1],body.mode))throw fail(404,'Item não está mais aberto.');return out(200,{ok:true});}
        m=path.match(/^\/api\/cases\/([a-f0-9]{32})\/resolve$/);
        if(m){only();if(!store.resolve(m[1]))throw fail(404,'Item não está mais aberto.');return out(200,{ok:true});}
      }
      throw fail(404,'Recurso não encontrado.');
    }catch(e){out(Number.isInteger(e.code)?e.code:500, {error:Number.isInteger(e.code)?e.message:'Erro interno da estação.'});}
  });
  srv.requestTimeout=15000;srv.headersTimeout=10000;return srv;
}
