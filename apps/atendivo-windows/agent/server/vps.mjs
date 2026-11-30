// Perfil de baixo custo: dados de mensagens só depois de confirmar o título do grupo.
// A lista de contatos pessoais não entra neste perfil. Não há provedor de IA.
import {Reader} from './whatsapp.mjs';
const group=j=>typeof j==='string'&&/^[\d-]+@g\.us$/.test(j);
const titleOK=s=>typeof s==='string'&&/^VCD \+ \S/u.test(s);
export const localOnly=Object.freeze({enabled:false,provider:'off',model:'',key:null});
export class VcdReader extends Reader{
 constructor(s){super(s);this.permitidos=new Set();}
 contact(){} learn(){}
 room(r,user){
  if(!user?.id||!group(r?.id))return;
  const title=r.subject??r.name;
  // Atualização sem título não autoriza pela primeira vez nem cancela uma permissão.
  if(title==null)return;
  const k=this.cid(r.id);
  if(!titleOK(title)){this.permitidos.delete(k);this.s.db.prepare('DELETE FROM chats WHERE id=?').run(k);return;}
  const novo=!this.s.db.prepare('SELECT 1 FROM chats WHERE id=?').get(k);
  this.permitidos.add(k);super.room({id:r.id,subject:title},user);
  if(novo){this.s.setCategory(k,'work');this.s.watch(k,true);}
 }
 message(row,user,now=Date.now()){
  const j=row?.key?.remoteJid;if(!group(j)||!this.permitidos.has(this.cid(j)))return;
  super.message(row,user,now);
 }
}
