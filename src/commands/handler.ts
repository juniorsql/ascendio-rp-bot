import { AttachmentBuilder, MessageFlags, PermissionFlagsBits, TextDisplayBuilder, type Client, type Interaction, type ChatInputCommandInteraction, type ModalSubmitInteraction } from 'discord.js';
import type { Env } from '../config/env.js';
import { punishmentInteraction } from '../services/punishments.js';
import { showDepartures } from '../events/departures.js';
import { kinds, palette, type Kind } from '../config/defaults.js';
import { controls, form, postForm, linkForm, closingForm, videoForm, youtubeForm, peopleForm } from '../components/forms.js';
import { errorCode, log } from '../logs/logger.js';
import { Drafts, maxPublicationMentions, publish, publicationAuditAction, publicationOptions, type Draft } from '../services/drafts.js';
import { authorized, target, assertEveryonePermissions, assertMentionRecipients } from '../services/discord.js';
import type { Store } from '../services/store.js';
import { postEmbed, rulesEmbeds, welcomeEmbed, type Post } from '../templates/embeds.js';
import { color, fields, imageUrl, safeText, text, urlButtons, UserError } from '../validation/input.js';
import type { Tickets } from '../tickets/service.js';
import { ticketInteraction } from '../tickets/handler.js';
import { publicationCard } from '../components/publication-card.js';
import { downloadPublicationVideo, publicationVideo } from '../services/publication-video.js';
import { youtubeUrl } from '../validation/youtube.js';
import { allowlistInteraction } from '../allowlist/handler.js';
import type { Allowlist } from '../allowlist/service.js';
import type { Referrals } from '../services/referrals.js';
export interface Context { client: Client; env: Env; store: Store; drafts: Drafts; tickets?: Tickets; allowlist?: Allowlist; referrals?: Referrals }
type Usable = ChatInputCommandInteraction | ModalSubmitInteraction | Extract<Interaction, { customId: string }>;
const none = { parse: [] as never[], repliedUser: false };
let videoPublicationInProgress = false;
function kindOf(value: string): Kind {
  if (!(kinds as readonly string[]).includes(value)) throw new UserError('Tipo de publicação inválido.');
  return value as Kind;
}
async function currentMember(i: Usable, ctx: Context, configure = false) {
  if (!i.guild || i.guildId !== ctx.env.guildId) throw new UserError('Este bot está restrito ao servidor configurado.');
  const member = await i.guild.members.fetch({ user: i.user.id, force: true });
  if (!authorized(member, ctx.store.snapshot().config, configure)) throw new UserError(configure ? 'Você precisa da permissão Gerenciar servidor.' : 'Acesso restrito à administração ou aos cargos autorizados.');
  return member;
}
async function destination(i: Usable, ctx: Context, channelId: string) {
  const ch = await target(ctx.client, ctx.env.guildId, channelId);
  const member = await currentMember(i, ctx);
  if (!ch.permissionsFor(member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) throw new UserError('Você precisa de acesso para ver e enviar mensagens no destino.');
  return ch;
}
async function audit(ctx: Context, userId: string, action: string, channelId?: string, messageId?: string) {
  log(action, { guildId: ctx.env.guildId, userId, channelId, messageId });
  const logId = ctx.store.snapshot().config.logChannelId;
  if (!logId) return;
  try {
    const ch = await target(ctx.client, ctx.env.guildId, logId);
    await ch.send({ content: `**Ascendio RP • Registro administrativo**\nAção: \`${action}\`\nResponsável: ${userId}${channelId ? `\nCanal: <#${channelId}>` : ''}${messageId && channelId ? `\nPublicação: https://discord.com/channels/${ctx.env.guildId}/${channelId}/${messageId}` : ''}`, allowedMentions: none });
  } catch (error) { log('audit_channel_failed', { code: errorCode(error) }, 'warn'); }
}
async function changed(ctx: Context, userId: string, action: string, mutate: (config: ReturnType<Store['snapshot']>['config']) => void) {
  await ctx.store.transact(state => { mutate(state.config); state.audit.push({ time: Date.now(), userId, action }); });
  await audit(ctx, userId, action);
}
function preview(d: Draft) {
  const notification = d.notifyEveryone ? '**@everyone ATIVADO:** ao clicar em Publicar, a mensagem mencionará todos no canal de destino.' : 'Notificação @everyone: desativada.';
  const people = d.notifyUserIds.length ? `\nPessoas marcadas: ${d.notifyUserIds.map(id => `<@${id}>`).join(' ')}` : '';
  const content = `**PRÉVIA PRIVADA** • Destino: <#${d.channelId}>\n${notification}${people}\nBotões de URL: ${d.links.length}/5. Confira o conteúdo antes de publicar. Expira em 15 minutos a partir da criação.`;
  if (d.layoutV2) return { content: null, embeds: [], flags: MessageFlags.IsComponentsV2 as const, components: [new TextDisplayBuilder().setContent(content), publicationCard(d.embeds, d.post?.imagePosition ?? 'bottom', content, d.post?.closingText, d.video?.url, d.youtube), ...controls(d)], allowedMentions: none };
  return { content, embeds: d.embeds, components: controls(d), allowedMentions: none };
}
function completedPreview(d: Draft, content: string) {
  return d.layoutV2 ? { content: null, embeds: [], flags: MessageFlags.IsComponentsV2 as const, components: [new TextDisplayBuilder().setContent(content)], allowedMentions: none }
    : { content, embeds: [], components: [], allowedMentions: none };
}
async function configCommand(i: ChatInputCommandInteraction, ctx: Context) {
  const config = ctx.store.snapshot().config;
  const sub = i.options.getSubcommand();
  if (sub === 'identidade') return i.showModal(form('cfg:identity', 'Identidade da comunidade', [
    { id: 'name', label: 'Nome do servidor', value: config.name, max: 80 },
    { id: 'logo', label: 'Logotipo original (HTTPS)', value: config.logo, max: 2048, required: false },
  ]));
  if (sub === 'boas-vindas') return i.showModal(form('cfg:welcome', 'Mensagem de boas-vindas', [
    { id: 'title', label: 'Título', value: config.welcomeTitle, max: 200 },
    { id: 'body', label: 'Use {membro}, {servidor} e {regras}', value: config.welcomeText, max: 2500, paragraph: true },
  ]));
  if (sub === 'template') {
    const kind = kindOf(i.options.getString('tipo', true)); const t = config.templates[kind];
    return i.showModal(form(`cfg:template:${kind}`, 'Template de publicação', [
      { id: 'color', label: 'Cor hexadecimal', value: `#${t.color.toString(16).padStart(6, '0')}`, max: 7 },
      { id: 'image', label: 'Imagem padrão (HTTPS)', value: t.image, max: 2048, required: false },
      { id: 'thumbnail', label: 'Miniatura padrão (HTTPS)', value: t.thumbnail, max: 2048, required: false },
    ]));
  }
  if (sub === 'regra') {
    const index = i.options.getInteger('categoria', true); const r = config.rules[index];
    if (!r) throw new UserError('Categoria inválida.');
    return i.showModal(form(`cfg:rule:${index}`, 'Editar categoria do regulamento', [
      { id: 'title', label: 'Título da categoria', value: r.title, max: 80 },
      { id: 'body', label: 'Conteúdo definido pela administração', value: r.content, max: 500, paragraph: true },
      { id: 'official', label: 'Conteúdo oficial? Digite sim ou nao', value: r.official ? 'sim' : 'nao', max: 3 },
    ]));
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (sub === 'ver') {
    const display = (id: string) => id ? `<#${id}>` : 'Desativado';
    return i.editReply({ content: `**${safeText(config.name)} • Configuração**\nBoas-vindas: ${display(config.welcomeChannelId)}\nRegras: ${display(config.rulesChannelId)}\nLogs: ${display(config.logChannelId)}\nCargos de publicação: ${config.adminRoleIds.join(', ') || 'Nenhum'}\nRegras oficiais: ${config.rules.filter(r => r.official).length}/8\nUse os subcomandos para editar a configuração.`, allowedMentions: none });
  }
  if (sub === 'exportar') return i.editReply({ content: 'Configuração sem tokens. Guarde uma cópia em local restrito. Para restauração, veja o README.', files: [new AttachmentBuilder(Buffer.from(JSON.stringify(config, null, 2)), { name: 'ascendio-config.json' })] });
  if (sub === 'historico') {
    const state = ctx.store.snapshot();
    const lines = state.audit.slice(-15).map(a => `${new Date(a.time).toISOString()} • ${a.action} • ${a.userId}${a.messageId ? ` • ${a.messageId}` : ''}`);
    return i.editReply({ content: `**Registro recente**\n${lines.join('\n') || 'Sem ações.'}\n\nReservas pendentes: ${state.receipts.filter(r => r.status === 'sending').length}. Em caso de envio incerto, veja a recuperação no README.`, allowedMentions: none });
  }
  if (sub === 'testar-boas-vindas') return i.editReply({ content: 'Prévia privada. Nenhuma mensagem foi enviada ao canal de recepção.', embeds: welcomeEmbed(config, i.user.id), allowedMentions: none });
  if (sub === 'canal') {
    const usage = i.options.getString('uso', true);
    if (!['welcomeChannelId', 'logChannelId', 'rulesChannelId'].includes(usage)) throw new UserError('Uso do canal inválido.');
    const channelId = i.options.getChannel('destino')?.id ?? '';
    if (channelId) await target(ctx.client, ctx.env.guildId, channelId);
    await changed(ctx, i.user.id, `config_channel_${usage}`, c => { c[usage as 'welcomeChannelId' | 'logChannelId' | 'rulesChannelId'] = channelId; });
  } else if (sub === 'cargo') {
    const role = i.options.getRole('cargo', true);
    if (role.id === i.guildId || role.managed) throw new UserError('Escolha um cargo próprio da equipe; @everyone e cargos de integrações não são aceitos.');
    const add = i.options.getString('acao', true) === 'adicionar';
    await changed(ctx, i.user.id, add ? 'config_role_add' : 'config_role_remove', c => { c.adminRoleIds = add ? [...new Set([...c.adminRoleIds, role.id])] : c.adminRoleIds.filter(id => id !== role.id); });
  } else throw new UserError('Subcomando desconhecido.');
  return i.editReply({ content: 'Configuração salva. A alteração já está em vigor.' });
}
async function configModal(i: ModalSubmitInteraction, ctx: Context) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const [, action, key] = i.customId.split(':');
  const value = (name: string) => i.fields.getTextInputValue(name).trim();
  await changed(ctx, i.user.id, `config_${action}`, c => {
    if (action === 'identity') { c.name = text(value('name'), 80); c.logo = imageUrl(value('logo')); }
    else if (action === 'welcome') { c.welcomeTitle = text(value('title'), 200); c.welcomeText = text(value('body'), 2500); }
    else if (action === 'template') {
      const kind = kindOf(key ?? '');
      c.templates[kind] = { color: color(value('color')), footer: c.templates[kind].footer, image: imageUrl(value('image')), thumbnail: imageUrl(value('thumbnail')) };
    } else if (action === 'rule') {
      const index = Number(key); if (!Number.isInteger(index) || !c.rules[index]) throw new UserError('Categoria inválida.');
      if (!['sim', 'nao', 'não'].includes(value('official').toLowerCase())) throw new UserError('Informe sim ou nao para o status oficial.');
      c.rules[index] = { title: text(value('title'), 80), content: text(value('body'), 500), official: value('official').toLowerCase() === 'sim' };
    } else throw new UserError('Formulário desconhecido.');
  });
  return i.editReply({ content: 'Configuração salva com sucesso.' });
}
async function handle(i: Interaction, ctx: Context) {
  if (!i.isChatInputCommand() && !i.isModalSubmit() && !i.isButton() && !i.isStringSelectMenu() && !i.isUserSelectMenu()) return;
  if ((i.isChatInputCommand() && i.commandName === 'allowlist') || ('customId' in i && i.customId.startsWith('al:'))) return allowlistInteraction(i, ctx.allowlist);
  if ('customId' in i && i.customId.startsWith('referral:')) {
    if (!ctx.referrals) throw new UserError('As indicações não estão disponíveis.');
    return ctx.referrals.handle(i);
  }
  if ((i.isChatInputCommand() && ['ticket', 'atendimentos'].includes(i.commandName)) || ('customId' in i && i.customId.startsWith('ticket:'))) return ticketInteraction(i, ctx);
  if ((i.isChatInputCommand() && i.commandName === 'punicao') || (i.isButton() && i.customId.startsWith('punicao:'))) {
    return punishmentInteraction(i, ctx.env);
  }
  if (i.isChatInputCommand() && i.commandName === 'saidas') return showDepartures(i, ctx);
  if (i.isChatInputCommand() && i.commandName === 'ajuda') {
    if (i.guildId !== ctx.env.guildId) throw new UserError('Este bot está restrito ao servidor configurado.');
    return i.reply({ content: '**Ascendio RP • Orientações**\nConsulte os canais de regras e ambientação antes de iniciar sua história.\n\n**Moderação:** use /punicao para registrar uma punição em Advertências.\n\n**Equipe:** use /anuncio, /evento, /spoiler ou /comunicado para compor uma publicação. Revise a prévia privada e confirme. /regras reúne o regulamento. /configurar edita os canais, cargos, identidade e templates.\n\nPublicações exigem Gerenciar mensagens ou um cargo autorizado. Configurações exigem Gerenciar servidor.', flags: MessageFlags.Ephemeral });
  }
  const configuring = (i.isChatInputCommand() && i.commandName === 'configurar') || (i.isModalSubmit() && i.customId.startsWith('cfg:'));
  await currentMember(i, ctx, configuring);
  if (i.isChatInputCommand()) {
    if (i.commandName === 'configurar') return configCommand(i, ctx);
    if (!['anuncio', 'evento', 'spoiler', 'comunicado', 'regras'].includes(i.commandName)) throw new UserError('Comando desconhecido.');
    const channelId = i.options.getChannel('canal', true).id;
    if (i.commandName === 'regras') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await destination(i, ctx, channelId);
      const draft = ctx.drafts.create({ ownerId: i.user.id, guildId: ctx.env.guildId, channelId, embeds: rulesEmbeds(ctx.store.snapshot().config) });
      return i.editReply(preview(draft));
    }
    const kind = kindOf(i.commandName === 'anuncio' ? i.options.getString('tipo', true) : i.commandName);
    return i.showModal(postForm(`post:new:${kind}:${channelId}`));
  }
  if (i.isModalSubmit()) {
    if (i.customId.startsWith('cfg:')) return configModal(i, ctx);
    if (i.customId.startsWith('people:edit:')) {
      const draft = ctx.drafts.get(i.customId.slice('people:edit:'.length), i.user.id, ctx.env.guildId);
      const notifyUserIds = [...(i.fields.getSelectedUsers('members')?.keys() ?? [])];
      if (notifyUserIds.length > maxPublicationMentions) throw new UserError(`Selecione até ${maxPublicationMentions} pessoas.`);
      draft.busy = true;
      try {
        if (i.isFromMessage()) await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
        const channel = await destination(i, ctx, draft.channelId);
        await assertMentionRecipients(channel, notifyUserIds);
        const reply = await i.editReply(preview({ ...draft, notifyUserIds }));
        draft.notifyUserIds = notifyUserIds;
        return reply;
      } finally { draft.busy = false; }
    }
    if (i.customId.startsWith('youtube:edit:')) {
      const draft = ctx.drafts.get(i.customId.slice('youtube:edit:'.length), i.user.id, ctx.env.guildId);
      if (!draft.post) throw new UserError('Use o YouTube em uma publicação personalizada.');
      const youtube = youtubeUrl(i.fields.getTextInputValue('youtube'));
      const updated = { ...draft, youtube, layoutV2: draft.layoutV2 || !!youtube };
      draft.busy = true;
      try {
        if (i.isFromMessage()) await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
        await destination(i, ctx, draft.channelId);
        const reply = await i.editReply(preview(updated));
        draft.youtube = youtube;
        draft.layoutV2 = updated.layoutV2;
        return reply;
      } finally { draft.busy = false; }
    }
    if (i.customId.startsWith('video:edit:')) {
      const draft = ctx.drafts.get(i.customId.slice('video:edit:'.length), i.user.id, ctx.env.guildId);
      if (!draft.post) throw new UserError('Use o vídeo em uma publicação personalizada.');
      const file = i.fields.getUploadedFiles('video')?.first();
      const video = file ? publicationVideo(file) : undefined;
      const updated = { ...draft, video, layoutV2: draft.layoutV2 || !!video };
      draft.busy = true;
      try {
        if (i.isFromMessage()) await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
        await destination(i, ctx, draft.channelId);
        const reply = await i.editReply(preview(updated));
        draft.video = video;
        draft.layoutV2 = updated.layoutV2;
        return reply;
      } finally { draft.busy = false; }
    }
    if (i.customId.startsWith('closing:edit:')) {
      const draft = ctx.drafts.get(i.customId.slice('closing:edit:'.length), i.user.id, ctx.env.guildId);
      if (!draft.post) throw new UserError('O separador final está disponível nas publicações personalizadas.');
      const closingText = text(i.fields.getTextInputValue('closing'), 1500, 'Texto final', 0);
      const updated: Draft = { ...draft, layoutV2: draft.layoutV2 || !!closingText, post: { ...draft.post, closingText } };
      draft.busy = true;
      try {
        if (i.isFromMessage()) await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
        await destination(i, ctx, draft.channelId);
        const reply = await i.editReply(preview(updated));
        draft.layoutV2 = updated.layoutV2; draft.post = updated.post;
        return reply;
      } finally { draft.busy = false; }
    }
    if (i.customId.startsWith('links:edit:')) {
      const draft = ctx.drafts.get(i.customId.slice('links:edit:'.length), i.user.id, ctx.env.guildId);
      const links = urlButtons(i.fields.getTextInputValue('links'));
      draft.busy = true;
      try {
        if (i.isFromMessage()) await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
        await destination(i, ctx, draft.channelId);
        const reply = await i.editReply(preview({ ...draft, links }));
        draft.links = links;
        return reply;
      } finally { draft.busy = false; }
    }
    const [prefix, action, key, channel] = i.customId.split(':');
    if (prefix !== 'post' || !['new', 'edit'].includes(action ?? '')) throw new UserError('Formulário desconhecido.');
    if (i.isFromMessage()) await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
    const old = action === 'edit' ? ctx.drafts.get(key!, i.user.id, ctx.env.guildId) : undefined;
    const channelId = old?.channelId ?? channel!;
    await destination(i, ctx, channelId);
    const post: Post = { kind: old?.post?.kind ?? kindOf(key!), title: text(i.fields.getTextInputValue('title'), 256, 'Título'),
      description: text(i.fields.getTextInputValue('description'), 4000, 'Conteúdo'), image: imageUrl(i.fields.getTextInputValue('image')),
      thumbnail: imageUrl(i.fields.getTextInputValue('thumbnail')), fields: fields(i.fields.getTextInputValue('fields')), ...(old?.post?.color !== undefined ? { color: old.post.color } : {}), ...(old?.post?.imagePosition ? { imagePosition: old.post.imagePosition } : {}), ...(old?.post?.closingText !== undefined ? { closingText: old.post.closingText } : {}) };
    const embeds = postEmbed(post, ctx.store.snapshot().config);
    if (old) ctx.drafts.get(old.id, i.user.id, ctx.env.guildId);
    const draft = old ?? ctx.drafts.create({ ownerId: i.user.id, guildId: ctx.env.guildId, channelId, post, embeds });
    const updated = { ...draft, post, embeds };
    const reply = await i.editReply(preview(updated));
    draft.post = post; draft.embeds = embeds;
    return reply;
  }
  const [action, id] = i.customId.split(':');
  const draft = ctx.drafts.get(id!, i.user.id, ctx.env.guildId);
  if (i.isButton() && action === 'people') return i.showModal(peopleForm(draft));
  if (i.isButton() && action === 'youtube' && draft.post) return i.showModal(youtubeForm(draft));
  if (i.isButton() && action === 'video' && draft.post) return i.showModal(videoForm(draft));
  if (i.isButton() && action === 'closing' && draft.post) return i.showModal(closingForm(draft));
  if (i.isButton() && action === 'links') return i.showModal(linkForm(draft));
  if (i.isButton() && action === 'edit') return i.showModal(postForm(`post:edit:${draft.id}`, draft));
  if (i.isButton() && action === 'notify') {
    draft.busy = true;
    try {
      await i.deferUpdate();
      if (!draft.notifyEveryone) {
        const ch = await destination(i, ctx, draft.channelId);
        await assertEveryonePermissions(ch, await currentMember(i, ctx));
      }
      const enabled = !draft.notifyEveryone;
      const reply = await i.editReply(preview({ ...draft, notifyEveryone: enabled }));
      draft.notifyEveryone = enabled;
      return reply;
    } finally { draft.busy = false; }
  }
  if (i.isButton() && action === 'confirm') {
    // Trava antes da primeira espera: cancelar/editar não pode ultrapassar a confirmação.
    draft.busy = true;
    let holdsVideoSlot = false;
    try {
      await i.deferUpdate();
      let ch = await destination(i, ctx, draft.channelId);
      let video: Buffer | undefined;
      if (draft.video) {
        const me = await ch.guild.members.fetchMe({ force: true });
        if (!ch.permissionsFor(me)?.has(PermissionFlagsBits.AttachFiles)) throw new UserError('O bot precisa da permissão Anexar arquivos no canal de destino.');
        if (videoPublicationInProgress) throw new UserError('Outro vídeo está sendo publicado. Aguarde alguns instantes e tente novamente.');
        videoPublicationInProgress = holdsVideoSlot = true;
        video = await downloadPublicationVideo(draft.video);
        ch = await destination(i, ctx, draft.channelId);
      }
      if (draft.notifyEveryone) await assertEveryonePermissions(ch, await currentMember(i, ctx));
      await assertMentionRecipients(ch, draft.notifyUserIds);
      draft.busy = false;
      const messageId = await publish(draft, ctx.store, (_embeds, nonce) => ch.send(publicationOptions(draft, nonce, video)));
      ctx.drafts.remove(draft.id);
      await audit(ctx, i.user.id, publicationAuditAction(draft), ch.id, messageId);
      return i.editReply(completedPreview(draft, `Publicação enviada: https://discord.com/channels/${ctx.env.guildId}/${ch.id}/${messageId}`));
    } finally {
      if (holdsVideoSlot) videoPublicationInProgress = false;
      draft.busy = false;
    }
  }
  await i.deferUpdate();
  ctx.drafts.get(draft.id, i.user.id, ctx.env.guildId);
  if (i.isButton() && action === 'cancel') {
    ctx.drafts.remove(draft.id);
    await ctx.store.transact(s => { s.audit.push({ time: Date.now(), action: 'publication_cancelled', userId: i.user.id, channelId: draft.channelId }); });
    log('publication_cancelled', { userId: i.user.id, channelId: draft.channelId });
    return i.editReply(completedPreview(draft, 'Publicação cancelada.'));
  }
  if (i.isStringSelectMenu() && action === 'layout' && draft.post) {
    const position = i.values[0];
    if (position !== 'top' && position !== 'bottom') throw new UserError('Posição da imagem inválida.');
    const updated: Draft = { ...draft, layoutV2: draft.layoutV2 || position === 'top', post: { ...draft.post, imagePosition: position } };
    draft.busy = true;
    try {
      const reply = await i.editReply(preview(updated));
      draft.layoutV2 = updated.layoutV2; draft.post = updated.post;
      return reply;
    } finally { draft.busy = false; }
  }
  if (i.isStringSelectMenu() && action === 'theme' && draft.post) {
    const selection = i.values[0];
    const value = Number(selection);
    if (!(Object.values(palette) as number[]).includes(value)) throw new UserError('Cor inválida.');
    const updated = { ...draft.post, color: value };
    const embeds = postEmbed(updated, ctx.store.snapshot().config);
    const reply = await i.editReply(preview({ ...draft, post: updated, embeds }));
    draft.post = updated; draft.embeds = embeds;
    return reply;
  }
  throw new UserError('Componente desconhecido.');
}
export async function onInteraction(i: Interaction, ctx: Context): Promise<void> {
  try { await handle(i, ctx); }
  catch (error) {
    log(error instanceof UserError ? 'interaction_rejected' : 'interaction_failed', { userId: i.user.id, guildId: i.guildId ?? undefined, code: errorCode(error) }, error instanceof UserError ? 'warn' : 'error');
    if (!i.isRepliable()) return;
    const content = error instanceof UserError ? error.message : 'Não foi possível concluir a ação. Confira as permissões, o armazenamento e os logs; depois tente novamente.';
    try {
      if (i.replied || i.deferred) await i.followUp({ content, flags: MessageFlags.Ephemeral, allowedMentions: none });
      else await i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: none });
    } catch (replyError) { log('interaction_reply_failed', { code: errorCode(replyError) }, 'warn'); }
  }
}
