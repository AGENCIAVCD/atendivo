import {createServer} from 'node:http';
import {timingSafeEqual,createHash} from 'node:crypto';
import {enrich} from './ai.mjs';
export function engine(store,_bridge,cfg) {
  let busy=false;
  async function tick({ai=true}={}) {
    if(busy)return false;busy=true;
    try {if(ai)await enrich(store,cfg);store.scan();/* Radar somente leitura: nenhuma transmissão, inclusive ao próprio número. */return true;}
    finally{busy=false;}
  }
  return {tick};
}
const hash=s=>createHash('sha256').update(s).digest();
const fail=(code,msg)=>Object.assign(Error(msg),{code});
async function json(req){let buf='';for await (const part of req){buf+=part;if(buf.length>2048)throw fail(413,'Corpo muito grande.');}
  try{return JSON.parse(buf||'{}');}catch{throw fail(400,'JSON inválido.');}}
export function api({store,bridge,cfg,token,runner,port=47831}) {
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
      if(path==='/health'&&method==='GET')return out(200,{service:'atendivo',version:1});
      if(!timingSafeEqual(hash(req.headers.authorization||''),hash('Bearer '+token)))throw fail(401,'Token da estação inválido.');
      if(method==='GET'){
        if(path==='/api/state')return out(200,{...store.snapshot(),alerts:{selfEnabled:false},connection:bridge.status(),monitoring:{enabled:store.meta('monitorEnabled')==='1'},ai:{enabled:cfg.enabled,provider:cfg.enabled?cfg.provider:'off',status:store.meta('aiStatus')||'idle'},ingest:store.meta('ingestStatus')||'ok'});
        if(path==='/api/qr')return out(200,{state:bridge.state,qr:bridge.getQR()});
        if(path==='/api/alerts'){const now=Date.now(), ids=store.db.prepare("SELECT x.id FROM cases x JOIN chats c ON x.chat=c.id LEFT JOIN local_decisions d ON d.case_id=x.id WHERE c.category='work' AND x.done=0 AND x.active=1 AND x.ready<=? AND coalesce(d.mode,'')!='resolvido' AND coalesce(d.until,0)<=? ORDER BY x.ready").all(now,now).map(x=>x.id);return out(200,{ids});}
        const m=path.match(/^\/api\/chats\/([a-f0-9]{32})$/);if(m){if(!store.db.prepare('SELECT 1 FROM chats WHERE id=?').get(m[1]))throw fail(404,'Conversa não localizada.');return out(200,{messages:store.detail(m[1])});}
      }
      if(method==='POST'){
        if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw fail(415,'Envie JSON.');
        const body=await json(req);
        if(!body||Array.isArray(body)||typeof body!=='object')throw fail(400,'Pedido inválido.');
        const only=(...keys)=>{if(Object.keys(body).some(k=>!keys.includes(k)))throw fail(400,'Campo não reconhecido.');};
        if(path==='/api/monitor'){only('enabled');if(typeof body.enabled!=='boolean')throw fail(400,'Escolha inválida.');store.meta('monitorEnabled',body.enabled?'1':'0');if(body.enabled){if(typeof bridge.pair==='function')bridge.pair();else bridge.connect();}else bridge.stop();return out(200,{enabled:body.enabled});}
        if(path==='/api/pair'){only('renew');if(body.renew!==undefined&&typeof body.renew!=='boolean')throw fail(400,'Escolha inválida.');if(body.renew&&typeof bridge.stop==='function')bridge.stop();if(typeof bridge.pair==='function')bridge.pair();else bridge.connect();return out(202,{state:bridge.state});}
        if(path==='/api/scan'){only();const ok=await runner.tick({notify:false,ai:false});return out(ok?200:202,{scheduled:!ok});}
        let m=path.match(/^\/api\/chats\/([a-f0-9]{32})\/(category|ai|watch)$/);
        if(m&&m[2]==='category'){only('category');if(!['work','personal','review','auto'].includes(body.category))throw fail(400,'Categoria inválida.');if(!store.setCategory(m[1],body.category))throw fail(404,'Conversa não localizada.');store.scan();return out(200,{ok:true});}
        if(m&&m[2]==='watch'){only('enabled');if(typeof body.enabled!=='boolean')throw fail(400,'Escolha inválida.');if(!store.watch(m[1],body.enabled))throw fail(409,'Escolha um grupo profissional.');store.scan();return out(200,{ok:true});}
        if(m&&m[2]==='ai'){only('enabled');if(typeof body.enabled!=='boolean'||(!cfg.enabled&&body.enabled))throw fail(400,'Provedor de IA não configurado.');
          if(!store.allowAI(m[1],body.enabled))throw fail(409,'Primeiro confirme a categoria Profissional.');store.meta('aiSince:'+m[1],Date.now());return out(200,{ok:true});}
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
