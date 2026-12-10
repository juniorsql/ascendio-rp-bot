# Central de atendimento — 1.3.11

## Adicionar pessoas ao atendimento

Para ativar **Denúncia**, configure em `TICKETS_CONFIG.routes.denuncia` a categoria privada (`categoryId`), os três IDs de CEO, Coordenador e Administrador (`roleIds`) e um canal de registros privado da mesma categoria (`logChannelId`). O bot lê essa rota também ao reiniciar com um índice existente. Negue Ver canal a @everyone e permita somente aos três cargos e ao bot. O denunciante vê seu próprio canal. O dono e contas com permissão global de administrador têm acesso pelo Discord. A denúncia usa canal individual, não aceita convidados e mantém o acesso restrito depois do encerramento. O registro nunca vai para os logs gerais.

O botão **Adicionar pessoa** aparece nos tickets comuns abertos, inclusive nos atendimentos existentes após a atualização. Somente a equipe do setor ou um administrador que tenha acesso ao ticket pode usá-lo. O seletor é privado e permite pesquisar uma pessoa do servidor por vez. A autorização é conferida novamente ao selecionar.

A pessoa adicionada pode ler o histórico e conversar naquele ticket. Não recebe cargo de equipe nem pode assumir, encerrar ou adicionar outras pessoas por esse convite. Ao encerrar um canal, mantém acesso somente para leitura; em tópicos antigos, o bloqueio do tópico impede novas mensagens. Não são enviadas mensagens diretas ou notificações de menção.

Os participantes (máximo de 20 por ticket), a equipe que autorizou e a data ficam persistidos. Convites interrompidos são retomados sem duplicar o acesso, desde que a pessoa que autorizou ainda pertença à equipe e o ticket continue aberto. Os demais tickets, cargos e categorias mantêm os acessos anteriores.

## Painel de abertura

O painel Corujal de Hogwarts usa um card com título, assuntos e orientações finais separados por linhas. O menu mantém Suporte, Doações, Solicitar RP e Reportar bug. A atualização edita a mensagem existente, sem enviar avisos ou alterar as equipes e os tickets. Não há assinatura automática no rodapé.

Os encerramentos são registrados em um card com solicitante, setor, assunto, responsável, motivo e link do histórico. O ID do ticket e a data aparecem na parte inferior. As menções são silenciosas. A recuperação reconhece tanto os registros antigos em texto quanto os novos cards para evitar duplicatas após falhas de envio.

## Canais individuais: modo atual

Por escolha do responsável, a versão 1.3.3 restaura o modo tradicional: cada nova abertura cria um canal privado na categoria do setor. O aviso menciona a equipe dentro do próprio ticket, sem depender de um canal separado de avisos. No Ascendios RP: Suporte menciona Suporte, Solicitar RP menciona Storytelling e Doações menciona somente o proprietário, sem mencionar o cargo CEO ou Coordenador. Bugs mantém a equipe técnica já configurada. Administradores do Discord conservam acesso inerente.

Ao encerrar, o canal fica somente para leitura e vai para Tickets Fechados; o registro privado inclui o link do histórico. Se a categoria atingir 50 canais, o atendimento é encerrado e registrado, mas permanece na categoria de origem. Sem canal de arquivos configurado, o histórico fica no canal original. O limite de um atendimento ativo e o intervalo de um minuto valem por jogador e por tipo. A equipe mantém a exceção nos setores comuns.

`/ticket tradicional` ativa esse modo e atualiza o mesmo painel. Tickets e tópicos existentes mantêm seus IDs e seu funcionamento anterior, inclusive o encerramento de um tópico já aberto. As centrais antigas e os arquivos não são removidos. O modo é persistido e não volta a tópicos por causa de um antigo `TICKETS_USE_THREADS=true`.

Para a restauração na hospedagem, `TICKETS_USE_THREADS=false` altera uma configuração ainda em tópicos para canais na inicialização. Nessa transição aplica somente os cargos e destinatários das rotas do `TICKETS_CONFIG`; preserva canais configurados, painel, índice e históricos. Após a transição persistida, não reaplica a configuração inicial em todo reinício. IDs de pessoas a mencionar são conferidos contra a equipe atual antes do envio. Os avisos diretos mantêm reserva persistente e deduplicação; as menções do solicitante e de texto livre continuam neutralizadas.

## Compatibilidade com tópicos privados

Novos tickets são criados em tópicos **PrivateThread**, com convites de participantes desativados (`invitable: false`). O solicitante é adicionado explicitamente. A equipe acessa os tópicos por **Gerenciar tópicos**, concedido somente na central do respectivo departamento. Cada setor tem um canal fixo `atendimentos-suporte`, `atendimentos-doacoes`, `atendimentos-rp` ou `atendimentos-bug`, dentro da categoria existente.

As centrais são **ocultas por padrão** para @everyone e Convidado. Ao abrir o primeiro ticket em um setor, o bot atribui ao solicitante o cargo `Acesso a tickets • <setor>`, que não possui permissões no servidor, não fica destacado e não é mencionável. Sua única liberação é ver a central daquele setor e escrever em tópicos nos quais a pessoa já participa. O cargo não libera outros setores, postagem na central, criação de tópicos ou Gerenciar tópicos. Não permite ver os tickets das outras pessoas, mesmo que tenham o mesmo cargo de acesso.

O cargo é preservado após encerrar para permitir consultar o próprio histórico. Portanto, um setor usado anteriormente continua visível ao participante. Não atribua esses cargos manualmente como cargos de staff. Removê-los impede acesso aos tópicos daquele setor até a próxima abertura, quando o bot restaura o acesso. Após sair e voltar ao servidor, o Discord remove os cargos anteriores; abrir um atendimento no setor restaura o cargo de acesso, mas não reinsere participações em tópicos removidas pelo próprio Discord.

Somente os cargos de equipe configurados recebem Gerenciar tópicos na central, além do bot. Administradores do Discord conservam seu acesso inerente. Mudanças manuais nas sobrescritas bloqueiam novas aberturas até a administração restaurar a central com `/ticket topicos`. O bot valida que os cargos de acesso não possuem permissões globais ou funções administrativas antes de atribuí-los. Se falhar a atribuição, não cria o tópico e mantém uma reserva que pode ser retomada.

Na atualização 1.3.1, participantes humanos dos tópicos privados próprios já existentes, inclusive arquivados, recebem o cargo de acesso antes de a central ser ocultada. A migração pagina os participantes e tópicos arquivados, não copia mensagens, não reabre nem exclui conversas. Cargos de acesso e IDs ficam persistidos junto aos IDs das centrais. Repetir a configuração ou reiniciar reutiliza os mesmos cargos. Usa apenas quatro cargos fixos de acesso, sem uma sobrescrita de canal por usuário.

O encerramento bloqueia e arquiva o tópico **no mesmo canal pai**, sem excluir, copiar mensagens ou mover para Tickets Fechados. Mensagens e anexos continuam no próprio tópico. O registro privado mantém um link para a conversa, inclusive arquivada. Usuários sem Gerenciar tópicos não podem reabrir um tópico bloqueado. A equipe com essa permissão e administradores podem reabri-lo pela interface nativa do Discord; o estado administrativo do bot permanece encerrado.

`/atendimentos` mostra uma lista privada de até 20 chamados abertos acessíveis à equipe. As autorizações são conferidas novamente antes de assumir ou encerrar. O bot não concede convite permanente adicional ao atendente ao assumir. Como em qualquer tópico privado do Discord, membros adicionados manualmente e participantes que ingressarem por outros meios seguem as regras nativas de acesso; a administração deve revisar essas participações ao mudar a equipe.

Ative com `/ticket topicos`, que prepara os quatro canais e atualiza o painel. Alternativamente, `TICKETS_USE_THREADS=true` ativa o modo na próxima inicialização. O modo e os IDs das centrais ficam persistidos em `tickets.json`; reinícios os preservam. Novas inicializações atualizam as centrais existentes, sem duplicá-las. O bot precisa criar/gerenciar tópicos e enviar mensagens neles, além das permissões anteriores de canais.

Tópicos não ocupam uma vaga por atendimento na categoria. Continuam existindo limites do Discord para tópicos ativos e o limite do bot de 200 atendimentos ativos; o sistema não é ilimitado. O índice local mantém os últimos 500 encerrados, mas não exclui tópicos anteriores. A busca de abertura interrompida verifica tópicos ativos e páginas dos arquivados pelo nome com ID completo.

Nenhum ticket antigo é convertido ou excluído. Registros anteriores sem `kind: thread` continuam operando pelo fluxo de canais descrito abaixo.

Referências: [tópicos, privacidade e arquivamento](https://docs.discord.com/developers/topics/threads), [canais e limites](https://docs.discord.com/developers/resources/channel).

## Compatibilidade com tickets antigos em canais

O painel oferece Suporte, Doações, Solicitar RP, Reportar bug e, quando configurada, Denúncia. O solicitante preenche assunto e descrição em um formulário e recebe um link privado para o canal criado. Um jogador pode abrir tickets de tipos diferentes ao mesmo tempo. Bots não abrem nem assumem tickets.

Cada canal contém somente sobrescritas explícitas de @everyone (sem acesso), solicitante, bot e cargos responsáveis pelo departamento. Administradores do Discord continuam tendo o acesso inerente à permissão Administrator. Não se herdam os acessos genéricos da categoria. As permissões do membro são consultadas novamente a cada ação; possuir Gerenciar mensagens ou ser publicador não concede acesso ao atendimento.

## Equipes instaladas no Ascendios RP

| Assunto | Categoria existente | Equipe |
| --- | --- | --- |
| Suporte | Ticket Suporte | Administrador, Moderador e Suporte |
| Doações | Ticket Doações | CEO e Coordenador |
| Solicitar RP | Ticket Storytelling | Administrador e Storytelling |
| Reportar bug | Ticket Bugs | Administrador, Moderador, Suporte e Desenvolvedor |

O canal de entrada existente é reutilizado. Os registros de encerramento ficam no canal privado `📁・registros-de-tickets`, visível ao bot e aos administradores com Administrator. Textos do formulário são neutralizados.

## Avisos de abertura

O modo de tópicos prepara também quatro canais privados fixos: `avisos-suporte`, `avisos-doacoes`, `avisos-rp` e `avisos-bug`. Cada um fica na categoria do setor e permite acesso somente à equipe configurada e ao bot, além dos administradores do Discord. Convidado e os cargos de acesso dos solicitantes não recebem acesso a esses avisos.

Após confirmar a abertura, o bot envia um link para o atendimento e menciona apenas os cargos responsáveis pelo setor. Não usa @everyone, não notifica novamente o solicitante e não inclui assunto ou descrição nesse aviso. O bot precisa de Mencionar todos no canal de avisos para mencionar cargos não mencionáveis; `allowedMentions` limita o envio aos cargos autorizados. Som e notificações push dependem das preferências dos membros no Discord.

O destino e o estado do aviso são persistidos antes do envio. Falhas definitivas podem ser retomadas por `/ticket recuperar`, na inicialização ou na recuperação periódica. Se a resposta REST ficar incerta, o bot procura sua própria mensagem pelo ID do ticket; sem comprovação, preserva a reserva e não repete menções automaticamente. `/ticket status` informa avisos pendentes ou incertos. Tickets anteriores à atualização não recebem avisos retroativos.

As permissões exatas do destino são verificadas antes de enviar. Alterações manuais que abram o canal bloqueiam o aviso; `/ticket topicos` restaura os acessos e reutiliza os canais existentes. A falha do aviso não desfaz a abertura nem altera a privacidade do atendimento.

## Operação

- **Assumir atendimento:** somente a equipe do departamento ou administradores. O primeiro atendente fica registrado.
- **Encerrar ticket:** o solicitante ou a equipe abre um formulário para confirmar o motivo. Não existe botão de excluir conversa.
- Nos tickets antigos em canais, o canal fica somente para leitura e vai para **Tickets Fechados**, mantendo as mesmas pessoas autorizadas. Toda a conversa permanece no Discord. Se a categoria já tiver 50 canais, o canal permanece fechado na categoria atual.
- O registro privado informa solicitante, responsável, atendente, motivo e link para o canal arquivado.
- **Arquivo privado opcional.** Com `TICKETS_ARCHIVE_CHANNEL_ID` configurado, o bot verifica a cada cinco minutos os novos canais encerrados. O destino deve negar Ver canal a @everyone e permitir apenas o bot e o cargo Administrador. Para denúncias, o destino é sempre o canal restrito de registros de denúncias. Os ZIPs contêm conversa.txt, mensagens.json e os arquivos anexados. Para tickets grandes, o registro abre um índice privado com links para todas as partes. Extraia os ZIPs na mesma pasta. Para um anexo dividido, use Combinar arquivos no 7-Zip a partir do .001. A pasta archive-work dentro do diretório de dados guarda os arquivos e comprovantes durante a operação e é limpa após o encerramento confirmado. Links externos não são baixados. O bot confere os arquivos, baixa o ZIP publicado, compara o SHA-256, troca o link do registro e confere a conversa antes de excluir o canal. Falhas de acesso, conteúdo indisponível, tópicos associados ou divergências impedem a remoção. Confira os eventos ticket_archive_pending. Preserve os posts dos arquivos e mantenha o acesso do aplicativo ao conteúdo das mensagens. Para desativar a limpeza, retire a variável e reinicie.

## Comandos administrativos

Exigem **Gerenciar servidor**:

- `/ticket status`: configuração, atendimentos ativos e operações pendentes.
- `/ticket canais painel logs fechados`: define canal do painel, canal privado de registros e categoria de arquivo.
- `/ticket equipe tipo categoria cargo acao`: adiciona ou remove um cargo responsável. Repita para incluir vários cargos.
- `/ticket painel`: valida a configuração e publica ou atualiza a mesma mensagem. Não republica painéis duplicados.
- `/ticket recuperar`: tenta concluir operações interrompidas. Também ocorre ao iniciar e a cada cinco minutos.

Configurar o canal de entrada não muda automaticamente os cargos que podem vê-lo; respeita-se o acesso existente do servidor. O bot precisa gerenciar canais e permissões e ter acesso às categorias de abertura e arquivo. O painel e os registros precisam permitir envio, histórico, links e anexos ao bot. O canal de registros não pode estar aberto a @everyone.

## Persistência e configuração inicial

Se o canal de registros for removido, defina `TICKETS_LOG_CHANNEL_ID` com o ID de outro canal de texto privado e reinicie o bot. A inicialização valida o destino e os acessos antes de persistir somente o novo `logChannelId`. Painel, equipes, tickets e históricos são preservados. Um destino público, de outro servidor ou sem as permissões exigidas é recusado sem alterar a configuração salva. A variável pode ser removida após a correção, que permanece no estado persistido.

`DATA_DIR/tickets.json` é independente do estado de publicações. Contém configuração, ID do painel e o índice dos tickets. Escritas são serializadas, sincronizadas e trocadas por rename. Uma instância por servidor. Estado inválido causa recusa de início, sem sobrescrever os dados.

`TICKETS_CONFIG` pode conter um JSON inicial com `panelChannelId`, `logChannelId`, `closedCategoryId` e `routes`. Cada chave de `routes` (`suporte`, `doacoes`, `rp`, `bug`) contém `categoryId` e `roleIds` (lista de IDs). Esse JSON só é usado quando `tickets.json` ainda não existe; as alterações administrativas posteriores ficam preservadas. Faça backup de `state.json` e `tickets.json` com o processo parado.

O índice guarda até 500 encerrados e 200 ativos. A remoção de um encerrado antigo do índice **não apaga o canal no Discord**. Não usa Message Content Intent, cache de conversas, banco externo ou dependência adicional.

## Recuperação de falhas

Antes de criar o canal, persiste-se uma reserva `creating`. O tópico `ascendio-ticket:v1:ID:MEMBRO:TIPO` permite reencontrar canais quando a resposta da API se perde. Depois de um reinício, uma reserva com canal correspondente é concluída sem criar outro. Mensagens iniciais e registros usam nonce e busca de mensagens do próprio bot para evitar duplicação após falhas.

Se uma criação ficar incerta **e nenhum canal correspondente for encontrado**, a reserva continua bloqueada. Para liberar: pare o bot, faça backup de `tickets.json`, confira no Discord a inexistência do canal pelo tópico e só então remova a reserva `creating` correspondente. Não apague reservas indiscriminadamente. Uma resposta REST definitiva de erro 4xx, exceto 429, permite nova tentativa sem essa intervenção.

Um encerramento interrompido fica `closing`. As próximas tentativas repetem o bloqueio e arquivamento, procuram o registro pelo ID e concluem o estado. Não eliminam o canal se o envio do registro falhar. Se um canal ativo for removido manualmente, a próxima abertura atualiza o índice e pede nova tentativa.
