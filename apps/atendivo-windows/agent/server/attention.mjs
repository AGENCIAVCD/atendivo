// Operational incidents are distinct from unanswered questions. No sender-role guess.
const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const DAY=86400000;
const platforms=s=>['google','meta','facebook','instagram','site'].filter(k=>new RegExp('\\b'+k+'\\b').test(s));
export function reviewDeadline(text,at){
 const m=norm(text).match(/\b(?:de\s+)?(?:\d+\s+a\s+)?(\d+)\s+dias?\s+uteis\b/);
 if(!m || +m[1]<1 || +m[1]>20)return null;
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at)).split('-').map(Number);
 let d=Date.UTC(parts[0],parts[1]-1,parts[2],3),left=+m[1];
 while(left){d+=DAY;const day=new Date(d).getUTCDay();if(day!==0&&day!==6)left--;}
 return d+DAY-1; // Estimated weekday window, not a legal deadline or holiday calendar.
}
export function operationalAttention(messages){
 const open=new Map();
 for(const m of [...messages].sort((a,b)=>a.at-b.at)){
  const s=norm(m.body),ps=platforms(s);
  // A different platform's report, a file, or a new question is not proof of recovery.
  for(const [k,v] of open){
   const linked=ps.includes(k)||m.quoted===v.m.id;
   const accessChecked=k==='site'&&m.at-v.m.at<=30*60000&&(m.mine||m.role==='agency')&&/\b(?:acessei|abri|testei)\b[^.!?\n]{0,60}\b(?:normal|funcionando)\b/.test(s);
   if(accessChecked){open.delete(k);continue;}
   const restored=/\b(?:conta[^.!?\n]{0,60} (?:foi |ja foi |esta |ja esta )?(?:reativada|liberada|desbloqueada)|(?:campanhas|anuncios) (?:voltaram a (?:rodar|veicular)|reativados)|site (?:voltou ao ar|restabelecido))\b/.test(s);
   if(linked&&restored&&!/\b(?:nao|ainda nao)\b/.test(s))open.delete(k);
  }
  const incident=/\b(?:conta[^.!?\n]{0,85} (?:foi suspensa|esta suspensa|foi bloqueada|esta bloqueada)|site (?:esta fora do ar|caiu|fora do ar))\b/.test(s);
  if(!incident||/\b(?:se|caso|evitar)\s+(?:a |uma |nossa )?(?:conta|site)\b/.test(s)||/\bnao (?:foi|esta) (?:suspensa|bloqueada)\b/.test(s))continue;
  const affected=ps[0];if(!affected)continue;
  const due=reviewDeadline(s,m.at);
  open.set(affected,{m,type:'blocker',due,at:due||m.at+15*60000});
 }
 return [...open.values()];
}
