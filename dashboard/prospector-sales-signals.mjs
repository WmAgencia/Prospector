// Deterministic signals for the owner's original recorded portfolio proposal.
// No generic AI may replace the approved audio with an improvised text pitch.
import {salesEnding} from './sales-policy.mjs';
const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const negative=s=>Boolean(salesEnding(s))||/\b(?:nao|nunca|jamais)\s+(?:quero|gostei|tenho|podem|pode|manda|envie|envia|preciso|estou|estamos|vou)\b/.test(s);
// A clear refusal is terminal. Never treat words like "falar" in
// "não dá tempo de falar" as consent to send a recorded sales pitch.
export function declinesProposalAudio(text=''){
 const s=norm(text);
 if(!s||s.length>1500)return false;
 if(/(?:^|[.!?]\s*)(?:nao[, ]+)?(?:amigo[, ]+)?(?:so|apenas|somente)\s+(?:fac[oa]|atendo|recebo|quero|trato)?\s*(?:de\s+)?orcamentos\b/.test(s))return true;
 if(/\b(?:so|apenas|somente)\s+(?:trabalho\s+com\s+|recebo\s+|atendo\s+)?orcamentos\b/.test(s))return true;
 if(/\bnao\s+(?:da\s+tempo|tenho\s+tempo|posso|vou|queremos|quero|tenho\s+interesse|me\s+interessa|preciso|estamos\s+interessados)\b/.test(s) &&
    !/\bnao\s+(?:da\s+tempo|posso)\s+(?:esperar|agora)\b.*\b(?:pode\s+enviar|manda(?:r)?)\b/.test(s))return true;
 if(/^(?:nao[,!. ]+)?(?:obrigad[oa]|valeu)[.! ]*$/.test(s)&&/^(?:nao)\b/.test(s))return true;
 if(/^(?:nao[,!. ]+)(?:amigo[,!. ]+)?(?:obrigad[oa]|prefiro\s+nao|pode\s+deixar|sem\s+interesse)\b/.test(s))return true;
 return false;
}

export function requestsWrittenProposal(text=''){
 const s=norm(text);
 if(!s||s.length>500||/\b(?:sem interesse|nao (?:tenho|temos) interesse|nao (?:quero|queremos) (?:receber|a proposta|o site|nada)|nao (?:me |nos )?(?:contate|envie mais|mande mais)|pare de|nao precisa|deixa pra la|prefiro nao|mais tarde|ouco depois|ouvir depois|nao quero falar)\b/.test(s))return false;
 if(salesEnding(s)==='OPT_OUT'||salesEnding(s)==='HUMAN_REVIEW')return false;
 return /\b(?:nao (?:consigo|posso|podemos|conseguimos|da para|da pra|tenho como|tem como) (?:agora |no momento )?(?:ouvir|escutar|reproduzir) (?:o |um |esse |seu )?(?:audio|audios)|(?:estou|to) sem (?:som|audio)|(?:pode|poderia|consegue|prefiro|prefira) (?:me )?(?:enviar|mandar|passar|receber|ser|explicar|falar) (?:a proposta |por favor )?(?:por escrito|por texto|em texto|digitado|digitada)|(?:manda|mande|envia|envie|me manda|me envia) (?:a proposta |por favor )?(?:por escrito|por texto|em texto|digitado|digitada)|(?:prefiro|so consigo receber) (?:por escrito|por texto|em texto|mensagem de texto)|(?:por escrito|por texto|em texto) (?:por favor|pfv|pf))\b/.test(s)||/^(?:por escrito|por texto|em texto|texto|pode ser por mensagem)[.!? ]*$/.test(s);
}
export function acceptsProposalAudio(text=''){
 const original=norm(text);
 if(!original||original.length>280||negative(original)||requestsWrittenProposal(original))return false;
 // A polite greeting before an explicit yes must not hide authorization.
 const s=original.replace(/^\*{0,2}[a-z][a-z .'-]{0,40} \([a-z e]{3,70}\):\*{0,2}\s*/, '').replace(/^(?:oi|ola|bom dia|boa tarde|boa noite)[,! .-]+(?=(?:sim|pode|manda|envia|envie|claro)\b)/,'');
 if(/^(?:sim|claro|pode|pode sim|com certeza|beleza|blz|ok|okay|ta bom|tudo bem|manda|envia|envie|pode mandar|pode enviar|pode falar|pode explicar|fala|manda ai|envia ai|pode sim mandar|pode ser|claro que pode|manda sim|envia sim)[.!? ]*$/.test(s))return true;
 // Direct permission addressed to the named representative.
 if(/^(?:com certeza|sim|claro|pode sim|pode mandar|pode enviar)[,!. ]+wesley[.! ]*$/.test(s))return true;
 // A greeting or polite check-in may precede the explicit permission.
 const polite=s.match(/^(?:(?:oi|ola|bom dia|boa tarde|boa noite)[,.! ]+)?(?:tudo (?:bem|bom|certo|otimo)|(?:estou|to) bem)(?:[, ]+e (?:voce|vc|vcs|voces|contigo|com voce))?[?!. ,;]+((?:sim|claro|pode|manda|envia|mande|envie|com certeza)\b.*)$/);
 if(polite&&polite[1]!==s&&acceptsProposalAudio(polite[1]))return true;
 // Common short Brazilian Portuguese answers to an explicit permission question.
 if(!s.includes('?')&&/^(?:(?:sim|claro|com certeza|beleza|ok|okay|ta bom|tudo bem)[,!;. ]+)?(?:pode(?:[,! ]+sim)?(?: (?:me )?(?:enviar|mandar|falar|explicar))?|(?:me )?(?:manda|envia|mande|envie)|sim|claro)(?: (?:o |um |a |essa |sua )?(?:audio|proposta|oferta|detalhes))?(?:[,!. ]+(?:sim|claro|por favor|pfv|pra mim|pode ser|obrigad[oa]|valeu))*[.! ]*$/.test(s)&&!/\b(?:mais tarde|depois|amanha|nao|nunca|quando eu)\b/.test(s))return true;
 // An affirmative answer to the already-sent permission question.
 if(/^(?:claro|sim|com certeza|beleza|ok|okay)[,!;. ]+(?:pode(?: sim)?|sim[,! ]+pode)[.! ]*$/.test(s))return true;
 // A tightly scoped typing or speech-transcription variation of an explicit yes.
 // Do not broadly replace "por", accept questions, or treat unrelated requests as permission.
 if(!s.includes('?')&&/^(?:claro|sim|com certeza|beleza|ok)[,!;. ]+(?:pode|por)(?: sim)? me (?:enviar|mandar)(?: (?:o |um |a |essa |sua )?(?:audio|proposta|oferta|detalhes))?(?:[,!. ]+(?:sim|por favor|pra mim))*[.! ]*$/.test(s))return true;
 if(!s.includes('?')&&/^(?:claro|sim|com certeza|beleza|ok)[,!;. ]+(?:pode(?: sim)?(?: me)? (?:enviar|mandar)|manda|envia|envie)(?: (?:o |um |a |essa |sua )?(?:audio|proposta|oferta|detalhes))?(?:[,!. ]+(?:sim|por favor|pra mim))*[.! ]*$/.test(s))return true;
 // Confirmations such as "Ok, pode enviar" are explicit consent to the
 // previous question asking to send the proposal by voice. Prior negative
 // screening above is mandatory, and the second part must be a send verb.
 if(/^(?:ok|okay|beleza|blz|ta bom|tudo bem)[,!;. ]+(?:pode(?: sim)?(?: me)? (?:enviar|mandar)|manda|envia|envie)(?: (?:o |um |a |essa |sua )?(?:audio|proposta|oferta|detalhes))?(?:[,!. ]+(?:sim|por favor|pra mim|quando puder))*[.!? ]*$/.test(s))return true;
 // Example from Villa Incantto: "Claro! Pode enviar o áudio que eu encaminho aos responsáveis".
 // Require an explicit permission verb AND a concrete audio/proposal object;
 // a generic greeting, auto-reply or quoted offer is not sufficient.
 if(/^(?:(?:claro|sim|com certeza)[,! .]+)?(?:pode(?: sim)?(?: me)? (?:enviar|mandar)|manda|envia)(?: (?:o |um |a |essa )?(?:audio|proposta|oferta))(?: (?:que|para que) (?:eu )?(?:encaminho|repasse|repasso|vou encaminhar|vou passar|vou repassar)(?: (?:aos?|para os|pros?|as?) (?:responsaveis?|responsavel|gestores?|gestor|diretoria|dono|proprietario)))?[.!? ]*$/.test(s))return true;
 // Explicit affirmative permission to forward the requested proposal.
 if(/^(?:pode sim|sim[, ]+pode|claro[, ]+pode)[,! .]+que (?:eu )?(?:encaminho|repasso|vou encaminhar|vou repassar) (?:para |ao |aos? |pro |pros? )(?:a |o |os |as )?(?:pessoa responsavel|responsavel|responsaveis|gestor|gestores|diretoria)[.! ]*$/.test(s))return true;
 // 'Pode sim, encaminho ao responsável' is an explicit authorization.
 if(/^(?:pode sim|sim[, ]+pode|claro[, ]+pode)[,! .]+(?:(?:eu )?encaminho|vou encaminhar|passo (?:para|pro|ao)|vou passar (?:para|pro|ao))\b/.test(s))return true;
 if(/^(?:sim[,!. ]*)?(?:pode(?: sim)?(?: me)? (?:mandar|enviar)|manda|envia|envie)(?: (?:o |um |a |essa )?(?:audio|proposta|oferta|detalhes))?(?:[,!. ]+(?:sim|por favor|pra mim|quando puder))*[.!? ]*$/.test(s))return true;
 if(/^(?:sim[,!. ]*)?(?:pode sim[,!. ]*)?(?:manda|envia|envie)(?: (?:o |um |a |essa )?(?:audio|proposta|oferta|detalhes))?(?:[,!. ]+(?:sim|por favor|pra mim))*[.!? ]*$/.test(s))return true;
 return /^(?:sim,? |claro,? |beleza,? |pode,? )?(?:pode |poderia |consegue )?(?:me )?(?:mandar|manda|enviar|envia|mostrar|mostra|apresentar|apresenta|explicar|explica|falar|fala|contar|conta)(?: (?:um |o |essa |a |sua )?(?:audio|proposta|ideia|oferta|detalhes|mais|pra mim|por favor|ai))?[.!? ]*$/.test(s)||
  /\b(?:quero ouvir|quero saber|gostaria de ouvir|pode mandar (?:o |um )?audio|manda (?:o |um )?audio|pode enviar a proposta)\b/.test(s);
}
export function interestedAfterProposal(text=''){
 const s=norm(text);
 if(!s||s.length>1100||negative(s))return false;
 if(/\b(?:nao tenho interesse|sem interesse|nao quero|nao gostei|por enquanto nao|agora nao|nao podemos|nao vou|talvez nao)\b/.test(s))return false;
 return /\b(?:tenho interesse|temos interesse|estou interessado|estamos interessados|achei interessante|gostei|gostamos|faz sentido|quero fazer|queremos fazer|quero fechar|vamos fechar|vamos marcar|pode marcar|vamos conversar|podemos conversar|quero conversar|me liga|pode me ligar|pode ligar|me chama|quero saber mais|quero entender melhor|quero ver|pode mostrar|manda a previa|manda um exemplo|como podemos comecar|quando podemos comecar|qual o valor|quanto custa|qual o preco|vamos agendar|podemos agendar)\b/.test(s)||
 /^(?:sim|claro|pode sim|com certeza|vamos|pode|quero)[.!? ]*$/.test(s);
}
