import {operationalAttention} from './attention.mjs';
export const MIN = 60_000, DAY = 1440 * MIN, PERIOD = 3 * MIN;
export const labels = {reply:'Sem resposta', promise:'Entrega combinada', follow:'Aguardando retorno', review_author:'Confirmar responsável', review_media:'Conferir mídia', review_subject:'Confirmar assunto', dependency:'Aguardando acesso', blocker:'Verificar bloqueio operacional'};
export const norm = (s='') => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const professional=/\b(agencia|cliente|briefing|brief|campanha|criativos?|midia|relatorio|contrato|proposta|orcamento|aprovacao|pauta|layout|trafego|equipe|producao|branding|performance|fatura|financeiro|entrega|orcamentos|comercial|negocio|conteudo|reuniao|ads)\b/g;
const personal=/\b(familia|mamae|papai|vovo|vozinha|irmao|irma|mae|pai|churrasco|aniversario|futebol|primos|almoco de domingo|amor|jantar em casa)\b/g;
export function classify(name, texts) {
  const score=(rx)=>new Set(norm(name).match(rx)||[]).size*3+new Set(norm(texts.join(' ')).match(rx)||[]).size;
  const p=score(personal), w=score(professional);
  return w>=2 && w>=p+2 ? 'work' : p>=2 && p>=w+2 ? 'personal' : 'review';
}
const withoutLinks=s=>String(s).replace(/https?:\/\/[^\s]+/gi,' ');
const requestText=s=>norm(withoutLinks(s)).replace(/\bqualquer duvida[^.!?]*(?:chamar|disposicao|ajudo)[^.!?]*/g,'').replace(/\bpode usar (?:esse|este|o) link[^.!?]*/g,'').replace(/\b(?:como (?:voce|voces) (?:esta|estao)|tudo (?:bem|bom|certo))\s*\?+/g,'');
export const wantReply = s=>/[a-z0-9]/.test(requestText(s)) && /\?|\b(pode[m]?|consegue[m]?|precis[oa]|aguardo|por favor|confirma|me (?:mande|envie|avise)|me (?:retorna|responde)|estou esperando|fico no aguardo)\b/.test(requestText(s));
const promise = text=>{const s=text.replace(/\b(?:o|ao|do|no|pelo|seu|meu|nosso|tive|teve|tenho|ter|sem|houve|um|algum|nenhum|recebi|aguardo) (?:envio|retorno)\b[^.!?]*/g,'').replace(/\b(?:se quiser|se precisar|caso queira|caso precise)\b[^.!?]*/g,'');return !/\b(nao|nunca|talvez)\s+(?:te |lhe |vou |consigo )*(?:envi|mand|entreg|retorn|consegu|promet|pass|sub)/.test(s) && /\b(vou (?:te |lhe |lhes )?(?:enviar|mandar|entregar|retornar|confirmar|subir|publicar|passar|revisar|atualizar|agendar|encaminhar|fazer|finalizar|preparar)|(?:te |lhe )?(?:envio|entrego|encaminho|retorno|te mando)\b|fica (?:combinado|marcado)|me comprometo)\b/.test(s);};
const delivered = s=>!/\b(nao|ainda nao)\s+(?:te )?(enviei|mandei|entreguei|publiquei|finalizei|segue)/.test(s) && /\b(enviei|mandei|entreguei|publiquei|finalizei|segue (?:o |a |em anexo)|aqui esta)\b/.test(s);
const tokenStop = new Set('para pela pelo hoje amanha sobre ainda assim segue segue envio mandei enviei cliente enviar mandar entreguei entregue anexo arquivo retorno combinado final depois ate vou documentos voce voces midia transcricao essa esse aquela seguem anexado assunto mesmo mesma estao como sobreja'.split(' '));
const terms=s=>norm(s).match(/[a-z0-9]{4,}/g)?.filter(w=>!tokenStop.has(w))||[];
const overlaps=(a,b)=>terms(a).some(w=>terms(b).includes(w));
const fmt = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'});
export function dueAt(text, at) {
  const s=norm(text), time=s.match(/\b(?:as\s+|ate\s+(?:as\s+)?)([01]?\d|2[0-3])(?:h(?:(\d\d))?|:(\d\d))?\b|\b([01]?\d|2[0-3])h(\d\d)?\b/);
  const calendar=s.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  const weekdays=['domingo','segunda','terca','quarta','quinta','sexta','sabado'];
  const weekday=weekdays.findIndex(k=>new RegExp('\\b'+k+'\\b').test(s));
  const endOfWeek=/\b(?:final|fim) (?:desta|dessa|da) semana\b/.test(s);
  if (!time&&!calendar&&weekday<0&&!endOfWeek&&!/\b(hoje|amanha)\b/.test(s)) return null;
  const [yr,mo,dy]=fmt.format(new Date(at)).split('-').map(Number);
  let base=Date.UTC(yr,mo-1,dy,3);
  if (calendar) {
    const date=+calendar[1],month=+calendar[2],year=+calendar[3]||yr;
    if(month<1||month>12||date<1||date>31||new Date(Date.UTC(year,month-1,date)).getUTCMonth()!==month-1) return null;
    base=Date.UTC(year,month-1,date,3);
  } else if(endOfWeek) base+=((7-new Date(base).getUTCDay())%7)*DAY;
  else if(/\bamanha\b/.test(s)) base+=DAY;
  else if(weekday>=0) base+=((weekday-new Date(base).getUTCDay()+7)%7)*DAY;
  const hour=time?Number(time[1]??time[4]):23, minute=time?Number(time[2]??time[3]??time[5]??0):59;
  return minute<60 ? base+(hour*60+minute)*MIN+(time?0:59999) : null;
}
const baseTopics=text=>new Set((norm(text).match(/\b(?:relatorios?|contratos?|orcamentos?|propostas?|campanhas?|videos?|fotos?|layouts?|artes?|logos?|sites?|paginas?|links?|planilhas?|cronogramas?|roteiros?|materiais|material|banners?|catalogos?|posts?)\b/g)||[]).map(w=>w==='materiais'?'material':w.replace(/s$/,'')));
const meeting=text=>/\b(?:reuniao|call|horario|videochamada)\b/.test(norm(text));
const mediaUnknown=m=>m.mediaPending===1 || !!m.media && (!m.body || /^\[M[ií]dia sem transcri[cç][aã]o\]$/.test(m.body.trim()));
// A short join/reschedule reply inherits only the recent meeting topic, never another task.
function contextualMessages(messages){
  let lastMeeting=-Infinity;
  return [...messages].sort((a,b)=>a.at-b.at).map(m=>{
    const topics=baseTopics(m.body), text=norm(m.body);
    const recent=m.at-lastMeeting<=60*MIN;
    if(meeting(text)||(recent && /\b(?:entrar|entraram|entra|podemo|deixa|deixamos|remarcar)\b/.test(text))){topics.add('meeting');lastMeeting=m.at;}
    return {...m,topics};
  });
}

// Rebuild signals deterministically from evidence, not from read/unread ticks.
export function derive(chat,messages,delay=15*MIN) {
  const pending=new Map(), promises=new Map(), waits=new Map();
  const creativeReplies=new Map(), corrections=new Map(), byId=new Map(messages.map(m=>[m.id,m]));
  for (const m of contextualMessages(messages)) {
    const s=norm(m.body), isGroup=chat.kind==='group', own=!!m.mine || m.role==='agency', thread=m.sender||m.chat;
    const uncertainMedia=mediaUnknown(m);
    // Explicit postponement invalidates only the old meeting issue, not unrelated work.
    if(m.topics.has('meeting') && /\b(?:deixa|deixamos|fica|ficamos) (?:para |pra )?(?:amanha|outro dia)\b/.test(s)){
      for(const map of [pending,waits,promises])for(const [k,p] of map)if(p.m.topics.has('meeting') && m.at-p.m.at<=60*MIN)map.delete(k);
    }
    // Unread media is evidence of missing context, never proof of delivery or non-response.
    if(uncertainMedia){
      for(const map of [pending,waits,promises])for(const p of map.values()){
        const quoted=m.quoted===p.m.id;
        const recent=!m.quoted && ((m.sender!==p.m.sender && m.at-p.m.at<=30*MIN) || ['promise','review_subject'].includes(p.type));
        if(quoted || recent)p.type='review_media';
      }
      // Partial OCR/video speech still contributes its text; missing visual context stays visible.
      if(!m.mediaText)continue;
    }
    if(isGroup && m.sender){
      const words=withoutLinks(s);
      if(m.quoted && /\b(?:eu mudo|vou (?:ajustar|corrigir|trocar|alterar))\b/.test(words)){
        for(const p of pending.values())if(p.m.id===m.quoted && /\b(?:imagem|foto|arte|post)\b/.test(norm(p.m.body)))creativeReplies.set(m.sender,{id:m.quoted,at:m.at});
        // Follow an explicit correction through the client's clarification, not just
        // an immediate quote of the first request. Two plausible requests = no merge.
        const note=byId.get(m.quoted),earlier=byId.get(note?.quoted);
        if(own && note && note.sender!==m.sender && earlier?.sender===m.sender &&
           m.at>=note.at && m.at-note.at<=30*MIN && /\b(?:troc\w*|mud\w*|ajust\w*|corrig\w*)\b/.test(norm(note.body)) &&
           /\b(?:foto|imagem|arte)\b/.test(norm(note.body)) && /\b(?:foto|imagem|arte)\b/.test(norm(earlier.body))){
          const possible=[...pending.values()].filter(p=>p.m.sender===note.sender && p.m.at<=earlier.at && note.at-p.m.at<=30*MIN && /\b(?:foto|imagem|arte)\b/.test(norm(p.m.body)));
          if(possible.length===1)creativeReplies.set(m.sender,{id:possible[0].m.id,at:m.at});
        }
      }
      if(/\b(?:segue|enviei|encaminhei) (?:o post corrigido|a arte corrigida|a imagem corrigida)\b/.test(words)){
        const r=creativeReplies.get(m.sender);if(r && m.at-r.at<=2*60*MIN)corrections.set(m.sender,{...r,at:m.at});
      }
      const receipt=/(?:^|[.!\n]\s*)(?:post (?:realizado|publicado)|publicacao realizada|postagem realizada|ja publiquei|post publicado com sucesso)\b/.test(words.trim()) && /https?:\/\/(?:www\.)?instagram\.com\/(?:p|reel)\/[a-z0-9_-]+/i.test(s);
      // Entrega explícita em resposta citada: encerra só o pedido correspondente.
      const affirmDelivery=/^(?:segue[m]? (?:em anexo |[oa]s? )|enviei |encaminhei |entreguei |publiquei |post realizado\b)/.test(words.trim());
      if(m.quoted && (receipt || affirmDelivery) && !/\b(?:ainda falta|nao consegui|parcial|pendente)\b/.test(words)){
        for(const [k,p] of pending)if(p.m.id===m.quoted && p.m.sender!==m.sender)pending.delete(k);
      }
      if(receipt){
        const r=corrections.get(m.sender);
        if(r && m.at-r.at<=2*60*MIN)for(const [k,p] of pending)if(p.m.id===r.id)pending.delete(k);
        if(!own && !wantReply(words) && !promise(words))continue;
      }
    }
    if (!own) {
      let approvalOnly=false;
      // Unquoted answers: match a single compatible open request. Never use silence,
      // names, a bare “ok”, a negative approval, or an unrelated topic as proof.
      if(isGroup && m.role==='client' && !m.quoted && !uncertainMedia){
        const words=withoutLinks(s).trim(),positive=/^(?:(?:oi|bom dia|boa tarde|boa noite|pessoal)[!, .]+)*(?:(?:esta |estao |tudo )?aprovad[oa]s?|aprovamos|pode[m]? publicar|autorizo a publicacao)\b/.test(words)
          && !/[?]|\b(?:nao|mas|exceto|menos|se|salvo|parcial|porem|falta|apenas|somente)\b/.test(words);
        approvalOnly=positive && /^(?:aprovad[oa]s?|aprovamos)(?:[.! ,]+(?:pode[m]? publicar|obrigad[oa]))?[.! ,]*$/.test(words.trim());
        const deliveredAnswer=/^(?:segue[m]?|enviei|encaminhei|anexei)\b/.test(words)&&!/[?]|\b(?:nao|falta|parcial)\b/.test(words);
        const timeAnswer=/^(?:(?:pode ser|prefiro|confirmado)[ ,]+)?(?:[aà]s? )?\d{1,2}(?:h(?:\d{2})?|:\d{2}| horas)\b/.test(words)&&!/[?]|\b(?:nao|talvez|se)\b/.test(words);
        if(positive||deliveredAnswer||timeAnswer){
          const candidates=[...waits.entries()].filter(([,f])=>f.type==='follow' && (!f.m.target||f.m.target===m.sender) && (timeAnswer?meeting(f.m.body)&&/horario|que horas/.test(norm(f.m.body)):positive?/\b(?:aprov\w*|valid\w*|publicar|ok)\b/.test(norm(f.m.body)):/\b(?:envi\w*|mand\w*|encaminh\w*|anex\w*)\b/.test(norm(f.m.body)))
            && (m.topics.size?[...m.topics].some(t=>f.m.topics.has(t)):(positive||timeAnswer) && m.at-f.m.at<=86400000));
          if(candidates.length===1)waits.delete(candidates[0][0]);
        }
      }
      for (const [k,f] of waits) if(!isGroup || (m.quoted===f.m.id && m.sender!==f.m.sender && m.role==='client')) waits.delete(k);
      if (/\b(ja resolvi|questao resolvida|pode desconsiderar|nao precisa mais responder)\b|\bnao precisa responder[.!]?$/.test(s.trim())) {const ownRequests=[...pending.entries()].filter(([,p])=>p.m.sender===m.sender);
        const matched=m.quoted?ownRequests.filter(([,p])=>p.m.id===m.quoted):m.topics.size?ownRequests.filter(([,p])=>[...m.topics].some(t=>p.m.topics.has(t))):ownRequests;
        if(matched.length===1)pending.delete(matched[0][0]);continue;}
      if (!approvalOnly && (!isGroup||m.directed||!!chat.watch) && (wantReply(s)||m.ai==='reply')) pending.set(m.id,{m,type:!isGroup||m.role==='client'?'reply':'review_author',at:m.at+delay});
    } else {
      const approval=/\b(?:consegue[m]?|pode[m]?|preciso que)\s+(?:me\s+)?(?:revis\w*|aprov\w*|valid\w*|confer\w*|confirm\w*|enviar|mandar|retornar)\b|\b(?:me da um ok|para (?:sua )?(?:aprovacao|validacao)|aguardo (?:seu |sua )?(?:ok|retorno|aprovacao))\b/.test(s);
      const sent=(delivered(s)||/\b(?:acabamos de publicar|post (?:realizado|publicado))\b/.test(s)||(/https?:\/\//.test(s)&&!promise(s))||/\b(?:ja (?:esta|estao) no ar|encaminhei|enviei|anexei|seguem|entreguei)\b/.test(s)) && !/\b(?:nao|ainda nao)\s+(?:enviei|encaminhei|entreguei|publiquei|anexei|esta no ar)\b/.test(s);

      const actual=m.topics;if(/https?:\/\//.test(s))actual.add('link');
      const sameTopic=p=>{const required=p.m.topics;return required.size>0 && [...required].every(w=>actual.has(w));};
      const related=p=>m.quoted===p.m.id || (!m.quoted && sameTopic(p));
      if (!isGroup) pending.clear();
      else for(const [k,p] of pending) if(m.quoted===p.m.id||(!m.quoted&&m.target&&m.target===p.m.sender&&related(p))||(!m.target && sent && related(p))) pending.delete(k);
      if(sent)for(const [k,p] of promises)if(related(p)||(!m.quoted&&!p.m.topics.size&&overlaps(p.m.body,m.body)))promises.delete(k);
      if (promise(s)||m.ai==='promise') {
        const due=dueAt(s,m.at);
        promises.set(m.id,{m,type:m.topics.size?'promise':'review_subject',due,at:due?Math.max(m.at,due-30*MIN):m.at+2*60*MIN});
      }
      if(wantReply(s)&&/\b(?:codigo|acesso|autorizacao)\b/.test(s)){
        const waiting=[...promises.values()].filter(p=>p.m.sender===m.sender&&m.at-p.m.at<=30*MIN).sort((a,b)=>b.m.at-a.m.at)[0];
        if(waiting)waiting.type='dependency';
      }
      if ((!promise(s) || sent || wantReply(s)) && (approval || wantReply(s) || /\b(aguardo|aguardando|nao tive retorno|fico no aguardo|me avise|me confirme|pode (?:me )?(?:confirmar|retornar|aprovar))\b/.test(s)||m.ai==='follow')) {
        for(const [k,f] of waits)if(m.quoted===f.m.id || (f.m.sender===m.sender && sameTopic(f)))waits.delete(k);
        waits.set(m.id,{m,type:'follow',at:m.at+DAY});
      }
    }
  }
  const operational=operationalAttention(messages), incidentIDs=new Set(operational.map(x=>x.m.id));
  return [...pending.values(),...promises.values(),...waits.values()].filter(x=>!incidentIDs.has(x.m.id)).concat(operational);
}
