// Perfil de baixo custo: dados de mensagens só depois de confirmar o título do grupo.
// A lista de contatos pessoais não entra neste perfil. Não há provedor de IA.
import {key} from './store.mjs';
import {Reader} from './whatsapp.mjs';
const group=j=>typeof j==='string'&&/^[\d-]+@g\.us$/.test(j);
const titleOK=s=>typeof s==='string'&&/^VCD \+ \S/u.test(s);
export const localOnly=Object.freeze({enabled:false,provider:'off',model:'',key:null});
export class VcdReader extends Reader{
 constructor(s){super(s);s.preservePortfolio=true;this.permitidos=new Set();s.db.exec("CREATE TABLE IF NOT EXISTS identity_conflicts(sender TEXT PRIMARY KEY)");}
 contact(){} learn(){}
 senderId(id){return key(String(id).replace(/:\d+@/,'@'));}
 room(r,user){
  if(!user?.id||!group(r?.id))return;
  const title=r.subject??r.name;
  // Atualização sem título não autoriza pela primeira vez nem cancela uma permissão.
  if(title==null)return;
  const k=this.cid(r.id);
  if(!titleOK(title)){this.permitidos.delete(k);this.s.db.prepare('INSERT OR IGNORE INTO excluded_rooms SELECT id,watch FROM chats WHERE id=?').run(k);this.s.db.prepare('UPDATE chats SET watch=0,ai=0 WHERE id=?').run(k);return;}
  const novo=!this.s.db.prepare('SELECT 1 FROM chats WHERE id=?').get(k);
  this.permitidos.add(k);super.room({id:r.id,subject:title},user);
  const prev=this.s.db.prepare('SELECT was_watch FROM excluded_rooms WHERE chat=?').get(k);
  if(prev){this.s.db.prepare('DELETE FROM excluded_rooms WHERE chat=?').run(k);this.s.watch(k,!!prev.was_watch);}
  if(novo){this.s.setCategory(k,'work');this.s.watch(k,true);}
 }
 message(row,user,now=Date.now()){
  const j=row?.key?.remoteJid;if(!group(j)||!this.permitidos.has(this.cid(j)))return;
  // Only pair identifiers attested on the same professional-group envelope.
  const ids=[row.key.participant,row.key.participantAlt].map(x=>String(x||'').replace(/:\d+@/,'@'));
  const lid=ids.find(x=>/^\d+@lid$/.test(x)),pn=ids.find(x=>/^\d{6,15}@s\.whatsapp\.net$/.test(x));
  if(lid&&pn){
   const from=key(lid),to=key(pn),db=this.s.db,prior=db.prepare('SELECT v FROM aliases WHERE k=?').get(from)?.v;
   const bound=id=>db.prepare('SELECT id FROM team_members WHERE active=1 AND sender=?').get(id)?.id;
   const left=bound(from),right=bound(to);
   if((prior&&prior!==to)||(left&&right&&left!==right)){
    db.prepare('INSERT OR IGNORE INTO identity_conflicts VALUES(?)').run(from);
    db.exec("UPDATE chats SET dirty=1 WHERE kind='group'");this.s.meta('identityConflict','requer_verificacao');
   }else if(!prior){
    db.prepare('INSERT INTO aliases VALUES(?,?)').run(from,to);
    db.prepare('UPDATE chats SET dirty=1 WHERE id IN (SELECT DISTINCT chat FROM msgs WHERE sender IN (?,?))').run(from,to);
   }
  }
  super.message(row,user,now);
 }
}
