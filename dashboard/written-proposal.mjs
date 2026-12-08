// Owner-approved alternative to the recorded proposal. WhatsApp uses single asterisks.
export const WRITTEN_PROPOSAL = `Sem problemas, vou te enviar por escrito!

Nós somos um time de desenvolvimento aqui de Sorocaba e, de tempos em tempos, selecionamos algumas empresas para fazer parte da vitrine de projetos do nosso site.

Vou te enviar o link para você dar uma olhada:
https://consecom.com.br

E a questão é que nós gostamos muito da empresa de vocês e queremos que ela faça parte da nossa vitrine. Tenho certeza de que o projeto vai ficar muito bonito!

Em troca da autorização para incluir o site de vocês na nossa vitrine, oferecemos um descontão no desenvolvimento.

A nossa ideia é entregar um site pra vocês, no padrão Consecom, incluindo *Um ano de domínio gratuito, Master SEO que é* nosso trabalho de otimização para melhorar o posicionamento orgânico da empresa no Google e o *Consecom Manager, que é* um produto nosso que transforma o ChatGPT de vocês em um gestor de tráfego autônomo, capaz de criar campanhas, gerenciar anúncios, analisar resultados e enviar relatórios diários, sem o custo de contratar um gestor de tráfego.

A ideia é entregar tudo isso, desde o desenvolvimento do site até o Consecom Manager, por um *valor único de R$ 470,00, sem mensalidade alguma*

Caso vocês tenham interesse, nós podemos fazer uma call no meet ainda hoje para definir tudo!`;
export const writtenReceiptId = greetingId => greetingId + ':written-proposal';
export const isWrittenReceiptId = id => String(id||'').endsWith(':written-proposal');
export const writtenProposalEnabled = () => process.env.PROSPECTOR_WRITTEN_PROPOSAL_ENABLED==='true' && !process.env.PROSPECTOR_TENANT_ID;
