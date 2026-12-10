import { join } from 'node:path';
import { archiveTicket } from './archive.js';
import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder, MessageFlags, PermissionFlagsBits as P, PermissionsBitField, SeparatorBuilder, StringSelectMenuBuilder, TextDisplayBuilder, type Client, type Guild, type GuildMember, type OverwriteResolvable, type TextChannel, type ThreadChannel } from 'discord.js';
import { errorCode, log } from '../logs/logger.js';
import { safeText, snowflake, text, UserError } from '../validation/input.js';
import { departments, ticketControlsVersion, ticketLabels, TicketStore, validateTicketConfig, type Department, type Ticket, type TicketConfig } from './store.js';
import { accessRole, assertHub, ensureHubs, findThread, grantHubAccess, threadName } from './thread-hubs.js';
import { assertNotificationChannel, ensureNotificationChannels, openingNotice } from './notifications.js';
import { closedTicketRecord, isClosedTicketRecord } from './records.js';

const none = { parse: [] as never[], repliedUser: false };
const read = [P.ViewChannel, P.ReadMessageHistory];
const write = [...read, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.AddReactions];
const never = [P.MentionEveryone, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
export function ticketOverwrites(guildId: string, botId: string, ownerId: string, roleIds: string[], closed = false, participantIds: string[] = []): OverwriteResolvable[] {
  if ([guildId, botId].includes(ownerId) || roleIds.includes(guildId) || roleIds.includes(botId) || participantIds.some(id => [guildId, botId].includes(id))) throw new UserError('Participantes do ticket inválidos.');
  const allow = closed ? read : write;
  const deny = closed ? [...never, P.SendMessages, P.AddReactions] : never;
  return [
    { id: guildId, type: 0, deny: [P.ViewChannel, ...deny] },
    ...[...new Set(roleIds)].map(id => ({ id, type: 0 as const, allow, deny })),
    ...[...new Set([ownerId, ...participantIds])].map(id => ({ id, type: 1 as const, allow, deny })),
    { id: botId, type: 1, allow: [...write, P.ManageChannels, P.ManageRoles, P.MentionEveryone], deny: never.filter(p => p !== P.MentionEveryone) },
  ];
}
export function ticketStaff(member: GuildMember, ticket: Pick<Ticket, 'roleIds'> & Partial<Pick<Ticket, 'department'>>): boolean {
  return !member.user.bot && ((ticket.department !== 'denuncia' && member.permissions.has(P.Administrator)) || ticket.roleIds.some(id => member.roles.cache.has(id)));
}
export function ticketControls(t: Ticket) {
  const closed = t.status === 'closed' || t.status === 'closing';
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`ticket:claim:${t.id}`).setLabel(t.claimedBy ? 'Atendimento assumido' : 'Assumir atendimento').setStyle(ButtonStyle.Primary).setDisabled(closed || !!t.claimedBy),
    new ButtonBuilder().setCustomId(`ticket:close:${t.id}`).setLabel(closed ? 'Atendimento encerrado' : 'Encerrar ticket').setStyle(ButtonStyle.Secondary).setDisabled(closed),
    ...(t.department === 'denuncia' ? [] : [
      new ButtonBuilder().setCustomId(`ticket:add:${t.id}`).setLabel('Adicionar pessoa').setEmoji('👤').setStyle(ButtonStyle.Secondary).setDisabled(closed),
      new ButtonBuilder().setCustomId(`ticket:remove:${t.id}`).setLabel('Remover pessoa').setStyle(ButtonStyle.Secondary).setDisabled(closed),
    ]),
  )];
}
export function ticketPanel(threads = false, reports = false) {
  const options: Department[] = reports ? [...departments, 'denuncia'] : [...departments];
  const card = new ContainerBuilder().setAccentColor(0xb49a61)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## 🦉 CORUJAL DE HOGWARTS'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Central de atendimento • Ascendio RP**\n\nPrecisa falar com a equipe? Escolha o assunto no menu abaixo e conte o que você precisa. Um ${threads ? 'tópico' : 'canal'} privado será aberto somente para você e os responsáveis pelo atendimento.\n\n📩 **Suporte** — Dúvidas e ajuda com o servidor.\n💎 **Doações** — Informações e atendimento sobre doações.\n📖 **Solicitar RP** — Pedidos e propostas de roleplay.\n⚠️ **Reportar bug** — Problemas técnicos e erros encontrados.${reports ? '\n🔒 **Denúncia** — Relate uma ocorrência ao CEO, à Coordenação e à Administração.' : ''}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Você pode abrir um ticket por tipo ao mesmo tempo.**\nDescreva sua solicitação com detalhes e aguarde a equipe. Não envie senhas ou tokens.${threads ? '\nAo encerrar, a conversa será arquivada, sem exclusão.' : ''}`));
  return {
    flags: MessageFlags.IsComponentsV2 as const,
    components: [card, new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('ticket:select').setPlaceholder('Selecione o assunto do atendimento').addOptions(...options.map(d => ({ label: ticketLabels[d].label, value: d, emoji: ticketLabels[d].emoji, description: ticketLabels[d].description }))))],
    allowedMentions: none,
  };
}
function topic(t: Ticket): string { return `ascendio-ticket:v1:${t.id}:${t.ownerId}:${t.department}`; }
function introduction(t: Ticket) {
  const status = t.status === 'closing' || t.status === 'closed' ? 'Encerrado' : t.claimedBy ? `Em atendimento por <@${t.claimedBy}>` : 'Aguardando a equipe';
  return {
    content: `<@${t.ownerId}>`, allowedMentions: none,
    embeds: [{ color: 0xb49a61, title: `${ticketLabels[t.department].emoji} ${ticketLabels[t.department].label}`, description: `**${safeText(t.subject)}**\n\n${safeText(t.description)}`, fields: [{ name: 'Situação', value: status }, { name: 'Privacidade', value: t.department === 'denuncia' ? 'Atendimento restrito ao denunciante, CEO, Coordenador e Administrador. Contas com permissão global de administrador também têm acesso. Envie as provas neste canal.' : 'Este canal é reservado ao solicitante, às pessoas adicionadas e à equipe responsável. Não envie senhas ou tokens.' }, ...((t.participants ?? []).some(p => !p.pending) ? [{ name: 'Pessoas adicionadas', value: t.participants!.filter(p => !p.pending).map(p => `<@${p.userId}>`).join(', ') }] : [])] }],
    components: ticketControls(t),
  };
}
export class Tickets {
  private locks = new Set<string>();
  constructor(readonly client: Client, readonly guildId: string, readonly store: TicketStore, readonly archiveChannelId = '') {}
  private async exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.locks.has(key)) throw new UserError('Essa solicitação já está sendo processada. Aguarde alguns instantes.');
    this.locks.add(key); try { return await fn(); } finally { this.locks.delete(key); }
  }
  private async guild(): Promise<Guild> { return this.client.guilds.fetch(this.guildId); }
  private async channel(id: string): Promise<TextChannel | ThreadChannel> {
    const ch = await this.client.channels.fetch(id, { force: true });
    if (!ch || (ch.type !== ChannelType.GuildText && ch.type !== ChannelType.PrivateThread) || ch.guildId !== this.guildId) throw new UserError('Canal de atendimento indisponível. Confira a configuração.');
    return ch;
  }
  private async textChannel(id: string): Promise<TextChannel> {
    const ch = await this.channel(id);
    if (ch.type !== ChannelType.GuildText) throw new UserError('Selecione um canal de texto para a central ou os registros.');
    return ch;
  }
  private assertPrivateTicket(alerts: TextChannel, t: Ticket): void {
    const expected = ticketOverwrites(this.guildId, this.client.user!.id, t.ownerId, t.roleIds);
    if (alerts.topic !== topic(t) || alerts.parentId !== t.categoryId || alerts.permissionOverwrites.cache.size !== expected.length || expected.some(o => {
      const actual = alerts.permissionOverwrites.cache.get(String(o.id));
      return !actual || actual.type !== o.type || actual.allow.bitfield !== new PermissionsBitField(o.allow).bitfield || actual.deny.bitfield !== new PermissionsBitField(o.deny).bitfield;
    })) throw new UserError('O acesso do canal do ticket foi alterado; o aviso não foi enviado.');
  }
  private async reportLog(config: TicketConfig): Promise<TextChannel> {
    const report = config.routes.denuncia;
    if (!report.logChannelId || !report.categoryId) throw new UserError('Denúncias indisponíveis no momento.');
    const logs = await this.textChannel(report.logChannelId);
    const overrides = logs.permissionOverwrites.cache;
    if (logs.parentId !== report.categoryId || !overrides.get(this.guildId)?.deny.has(P.ViewChannel)
      || overrides.some(o => o.allow.has(P.ViewChannel) && !(o.type === 0 ? report.roleIds.includes(o.id) : o.id === this.client.user!.id))
      || report.roleIds.some(id => !overrides.get(id)?.allow.has(P.ViewChannel))) {
      throw new UserError('O canal de registros de denúncias precisa estar restrito à equipe autorizada.');
    }
    return logs;
  }
  async member(userId: string): Promise<GuildMember> {
    let member: GuildMember;
    try { member = await (await this.guild()).members.fetch({ user: userId, force: true }); }
    catch (error) { if ((error as { code?: number }).code === 10007) throw new UserError('Essa pessoa não está mais no servidor.'); throw error; }
    if (!member) throw new UserError('Essa pessoa não está mais no servidor.');
    if (member.user.bot) throw new UserError('Bots não podem abrir ou assumir atendimentos.');
    return member;
  }
  async checkConfig(c = this.store.snapshot().config, checkHubs = true): Promise<void> {
    const guild = await this.guild();
    const me = await guild.members.fetchMe({ force: true });
    if (!me.permissions.has([P.ManageChannels, P.ManageRoles])) throw new UserError('O bot precisa de Gerenciar canais e Gerenciar permissões para os tickets.');
    const panel = await this.textChannel(c.panelChannelId), logs = await this.textChannel(c.logChannelId);
    if (panel.id === logs.id) throw new UserError('Use um canal privado separado para os registros.');
    for (const ch of [panel, logs]) if (!ch.permissionsFor(me)?.has([...write, P.ManageChannels, P.ManageRoles])) throw new UserError('O bot não possui as permissões necessárias no painel ou nos registros.');
    // Logs de tickets nunca são publicados em canal aberto ao cargo @everyone.
    if (logs.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel)) throw new UserError('O canal de registros precisa ser privado.');
    const categories = [...(c.mode === 'thread' ? [] : [c.closedCategoryId]), ...departments.map(d => c.routes[d].categoryId)];
    for (const id of categories) {
      const ch = await guild.channels.fetch(id, { force: true });
      if (!ch || ch.type !== ChannelType.GuildCategory || !ch.permissionsFor(me)?.has([P.ViewChannel, P.ManageChannels, P.ManageRoles])) throw new UserError('Categoria de tickets indisponível ou sem permissão para o bot.');
    }
    for (const d of departments) {
      if (!c.routes[d].roleIds.length) throw new UserError('Defina ao menos um cargo responsável por cada atendimento.');
      for (const id of c.routes[d].roleIds) {
        const role = await guild.roles.fetch(id);
        if (!role || role.id === guild.id || role.managed) throw new UserError('Escolha cargos próprios da equipe, sem @everyone ou integrações.');
      }
      if (c.mode === 'thread' && checkHubs) {
        await accessRole(guild, c.routes[d].accessRoleId ?? '', d);
        const hub = await this.textChannel(c.routes[d].parentChannelId ?? '');
        assertHub(hub, guild.id, this.client.user!.id, d, c.routes[d]);
        if (!hub.permissionsFor(me)?.has([P.ViewChannel, P.ReadMessageHistory, P.CreatePrivateThreads, P.ManageThreads, P.SendMessagesInThreads])) throw new UserError('O bot precisa criar, gerenciar e enviar mensagens em tópicos privados na central.');
      }
    }
  }
  async enableThreads(): Promise<void> {
    return this.exclusive('setup', async () => {
      const config = this.store.snapshot().config;
      await this.checkConfig({ ...config, mode: 'thread' }, false);
      const hubs = await ensureHubs(await this.guild(), config, this.client.user!.id);
      const alerts = await ensureNotificationChannels(await this.guild(), config, this.client.user!.id);
      await this.store.transact(s => { for (const d of departments) Object.assign(s.config.routes[d], hubs[d], { notificationChannelId: alerts[d] }); s.config.mode = 'thread'; });
      await this.checkConfig();
    });
  }
  async enableChannels(routes?: TicketConfig['routes']): Promise<void> {
    return this.exclusive('setup', async () => {
      const config = this.store.snapshot().config;
      const next: TicketConfig = { ...config, mode: 'channel', routes: structuredClone(config.routes) };
      if (routes) for (const d of departments) {
        const r = routes[d];
        Object.assign(next.routes[d], { roleIds: r.roleIds, mentionRoleIds: r.mentionRoleIds, mentionUserIds: r.mentionUserIds });
      }
      validateTicketConfig(next); await this.checkConfig(next);
      // Altera somente a configuração de novas aberturas, preservando tickets e participações.
      await this.store.transact(s => { s.config = next; });
      log('tickets_channel_mode', { guildId: this.guildId });
    });
  }
  async configureLogChannel(channelId: string): Promise<void> {
    return this.exclusive('setup', async () => {
      const config = this.store.snapshot().config;
      const next = { ...config, logChannelId: channelId };
      validateTicketConfig(next);
      await this.checkConfig(next);
      if (config.logChannelId === channelId) return;
      await this.store.transact(s => { s.config.logChannelId = channelId; });
      log('tickets_log_channel_configured', { guildId: this.guildId, channelId });
    });
  }
  async ensurePanel(): Promise<string> {
    return this.exclusive('panel', async () => {
      const state = this.store.snapshot();
      await this.checkConfig();
      const ch = await this.textChannel(state.config.panelChannelId);
      const panel = ticketPanel(state.config.mode === 'thread', !!state.config.routes.denuncia.categoryId);
      const previous = state.panelMessageId ? await ch.messages.fetch(state.panelMessageId).catch(e => { if (e.code !== 10008) throw e; return null; }) : null;
      if (previous) {
        if (previous.author.id !== this.client.user!.id) throw new UserError('O painel salvo não pertence a este bot.');
        await previous.edit({ ...panel, content: null, embeds: [] }); return previous.id;
      }
      // Recupera um envio cuja confirmação local tenha sido interrompida.
      const recent = await ch.messages.fetch({ limit: 50 });
      const found = recent.find(m => m.author.id === this.client.user!.id && m.components.some(row => 'components' in row && row.components.some(c => 'customId' in c && c.customId === 'ticket:select')));
      if (found) await found.edit({ ...panel, content: null, embeds: [] });
      const sent = found ?? await ch.send({ ...panel, nonce: `tp${this.guildId}`, enforceNonce: true });
      await this.store.transact(s => { s.panelMessageId = sent.id; });
      return sent.id;
    });
  }
  async assertPanelAccess(userId: string, channelId: string, messageId: string): Promise<GuildMember> {
    const s = this.store.snapshot();
    if (channelId !== s.config.panelChannelId || messageId !== s.panelMessageId) throw new UserError('Esse painel não está mais ativo. Use o painel atual de atendimento.');
    const member = await this.member(userId), ch = await this.channel(channelId);
    if (!ch.permissionsFor(member)?.has(P.ViewChannel)) throw new UserError('Você não possui acesso ao canal de atendimento.');
    return member;
  }
  canOpenMultiple(member: GuildMember, d: Department): boolean {
    return d !== 'denuncia' && Object.values(this.store.snapshot().config.routes).some(route => ticketStaff(member, route));
  }
  async open(ownerId: string, d: Department, subject: string, description: string): Promise<Ticket> {
    subject = text(subject, 100, 'Assunto'); description = text(description, 1800, 'Descrição');
    return this.exclusive(`owner:${ownerId}:${d}`, async () => {
      const owner = await this.member(ownerId);
      await this.checkConfig();
      const state = this.store.snapshot();
      if (d === 'denuncia') {
        await this.reportLog(state.config);
        const roles = await (await this.guild()).roles.fetch();
        const names = new Set(state.config.routes.denuncia.roleIds.map(id => {
          const role = roles.get(id);
          return role && !role.managed && role.id !== this.guildId ? role.name : '';
        }));
        if (!['CEO', 'Coordenador', 'Administrador'].every(name => names.has(name))) throw new UserError('Confira os cargos responsáveis por denúncias.');
      }
      const staff = this.canOpenMultiple(owner, d);
      const active = state.tickets.filter(t => t.ownerId === ownerId && t.department === d && t.status !== 'closed');
      let t = active.find(t => t.status === 'creating') ?? (staff ? undefined : active[0]);
      if (t && t.status !== 'creating') {
        try {
          await this.channel(t.channelId!);
          if (t.kind === 'thread') await grantHubAccess(owner, state.config.routes[t.department], t.department);
          await this.notifyOpened(t.id);
          return t;
        }
        catch (e) {
          if ((e as { code?: number }).code !== 10003) throw e;
          await this.store.transact(s => { Object.assign(s.tickets.find(r => r.id === t!.id)!, { status: 'closed', closedAt: Date.now(), reason: 'Canal removido manualmente.' }); });
          throw new UserError('O canal anterior foi removido. O registro foi atualizado; tente abrir novamente.');
        }
      }
      if (!t) {
        if (!staff && state.tickets.some(t => t.ownerId === ownerId && t.department === d && Date.now() - t.createdAt < 60_000)) throw new UserError('Aguarde um minuto antes de abrir outro ticket do mesmo tipo.');
        const route = state.config.routes[d];
        t = { id: randomUUID().replaceAll('-', '').slice(0, 20), ownerId, department: d, subject, description, categoryId: route.categoryId, roleIds: [...route.roleIds], createdAt: Date.now(), status: 'creating', ...(d !== 'denuncia' && state.config.mode === 'thread' ? { kind: 'thread' as const, parentChannelId: route.parentChannelId } : {}), ...(d !== 'denuncia' && state.config.mode === 'thread' && route.notificationChannelId ? { notificationStatus: 'pending' as const, notificationChannelId: route.notificationChannelId } : {}) };
        const reservation = t;
        await this.store.transact(s => {
          if (s.tickets.some(t => t.ownerId === ownerId && t.department === d && (t.status === 'creating' || (!staff && t.status !== 'closed')))) throw new UserError('Você já tem um ticket em andamento.');
          if (s.tickets.filter(t => t.status !== 'closed').length >= 200) throw new UserError('A central atingiu o limite de atendimentos. Procure a administração.');
          s.tickets.push(reservation);
        });
      }
      // A reserva sobrevive a erros REST e reinícios: o tópico é a chave de reconciliação.
      const guild = await this.guild();
      if (t.kind === 'thread') await grantHubAccess(owner, state.config.routes[t.department], t.department);
      const channels = await guild.channels.fetch();
      let ch: TextChannel | ThreadChannel | undefined = t.channelId ? await this.channel(t.channelId) : t.kind === 'thread'
        ? t.creationAttempted ? await findThread(await this.textChannel(t.parentChannelId!), t) : undefined
        : channels.find(c => c?.type === ChannelType.GuildText && c.topic === topic(t!)) as TextChannel | undefined;
      if (!ch) {
        if (t.creationAttempted) throw new UserError('A abertura anterior ficou sem confirmação. A equipe precisa conferir o registro pendente antes de liberar uma nova tentativa.');
        await this.store.transact(s => { s.tickets.find(r => r.id === t!.id)!.creationAttempted = true; });
        t.creationAttempted = true;
        try {
          if (t.kind === 'thread') {
            const parent = await this.textChannel(t.parentChannelId!);
            ch = await parent.threads.create({ name: threadName(t), type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 1440, reason: 'Atendimento privado do Ascendio RP' });
          } else ch = await guild.channels.create({ name: `${t.department}-${t.id.slice(0, 6)}`, type: ChannelType.GuildText, parent: t.categoryId, topic: topic(t), permissionOverwrites: ticketOverwrites(guild.id, this.client.user!.id, ownerId, t.roleIds), reason: 'Abertura de atendimento pelo Ascendio RP' });
        } catch (e) {
          const status = (e as { status?: number }).status;
          if (status && status >= 400 && status < 500 && status !== 429) await this.store.transact(s => { s.tickets.find(r => r.id === t!.id)!.creationAttempted = false; });
          throw e;
        }
      }
      const channel = ch;
      if (d === 'denuncia') {
        if (ch.type !== ChannelType.GuildText) throw new UserError('Canal de denúncia inválido.');
        this.assertPrivateTicket(ch, t);
      }
      if (!t.kind && (state.config.mode === 'channel' || d === 'denuncia') && !t.notificationStatus) {
        t.notificationStatus = 'pending'; t.notificationChannelId = ch.id;
      }
      await this.store.transact(s => { s.tickets.find(r => r.id === t!.id)!.channelId = channel.id; });
      if (ch.type === ChannelType.PrivateThread) {
        if (t.kind !== 'thread' || ch.parentId !== t.parentChannelId || ch.ownerId !== this.client.user!.id) throw new UserError('Tópico de atendimento não corresponde ao registro.');
        if (ch.archived) await ch.setArchived(false, 'Recuperar abertura interrompida');
        await ch.setInvitable(false, 'Privacidade do atendimento');
        await ch.members.add(ownerId);
      }
      if (!t.messageId) {
        const recent = await ch.messages.fetch({ limit: 20 });
        const old = recent.find(m => m.author.id === this.client.user!.id && m.components.some(row => 'components' in row && row.components.some(c => 'customId' in c && c.customId === `ticket:close:${t!.id}`)));
        if (old) await old.edit({ components: ticketControls(t) });
        const message = old ?? await ch.send({ ...introduction(t), nonce: t.id, enforceNonce: true });
        t.messageId = message.id;
      }
      t.channelId = ch.id; t.status = 'open'; t.controlsVersion = ticketControlsVersion;
      await this.store.transact(s => { Object.assign(s.tickets.find(r => r.id === t!.id)!, t); });
      log('ticket_opened', { userId: ownerId, channelId: ch.id });
      await this.notifyOpened(t.id);
      return t;
    });
  }
  private async notifyOpened(id: string): Promise<void> {
    try {
      await this.exclusive(`notice:${id}`, async () => {
        const t = this.store.snapshot().tickets.find(t => t.id === id);
        if (!t || t.status !== 'open' || !t.notificationStatus || t.notificationStatus === 'sent') return;
        const route = this.store.snapshot().config.routes[t.department];
        const alerts = await this.textChannel(t.notificationChannelId!);
        if (!t.kind && alerts.id === t.channelId) {
          this.assertPrivateTicket(alerts, t);
        } else assertNotificationChannel(alerts, this.guildId, this.client.user!.id, t.department, route);
        const guild = await this.guild(); const me = await guild.members.fetchMe({ force: true });
        if (!alerts.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.MentionEveryone])) throw new UserError('O bot precisa mencionar os cargos no canal privado de avisos.');
        const roles = (route.mentionRoleIds ?? t.roleIds).filter(id => t.roleIds.includes(id) && route.roleIds.includes(id));
        const users: string[] = [];
        for (const id of route.mentionUserIds ?? []) {
          const member = await this.member(id);
          if (!ticketStaff(member, t) || !ticketStaff(member, route)) throw new UserError('O destinatário não pertence à equipe do setor.');
          users.push(id);
        }
        if (!roles.length && !users.length) throw new UserError('A equipe do atendimento mudou. Revise o destinatário do aviso.');
        const recent = await alerts.messages.fetch({ limit: 100 });
        const old = recent.find(m => m.author.id === this.client.user!.id && m.content.includes(`Ticket: ${t.id}`));
        if (old) {
          await this.store.transact(s => { Object.assign(s.tickets.find(t => t.id === id)!, { notificationStatus: 'sent', notificationMessageId: old.id }); });
          return;
        }
        // Resultado REST incerto não pode produzir novas menções sem comprovar o envio anterior.
        if (t.notificationStatus === 'sending') throw new UserError('O aviso ficou sem confirmação; a reserva foi preservada para evitar notificações duplicadas.');
        await this.store.transact(s => { s.tickets.find(t => t.id === id)!.notificationStatus = 'sending'; });
        let message;
        try { message = await alerts.send(openingNotice(t, this.guildId, roles, users)); }
        catch (e) {
          const status = (e as { status?: number }).status;
          if (status && status >= 400 && status < 500 && status !== 429) await this.store.transact(s => { s.tickets.find(t => t.id === id)!.notificationStatus = 'pending'; });
          throw e;
        }
        await this.store.transact(s => { Object.assign(s.tickets.find(t => t.id === id)!, { notificationStatus: 'sent', notificationMessageId: message.id }); });
        log('ticket_opening_notified', { channelId: alerts.id, messageId: message.id, userId: t.ownerId });
      });
    } catch (e) { log('ticket_notification_pending', { code: errorCode(e) }, 'warn'); }
  }
  async getAuthorized(id: string, channelId: string, actorId: string, staffOnly = false): Promise<{ ticket: Ticket; channel: TextChannel | ThreadChannel; member: GuildMember }> {
    const ticket = this.store.snapshot().tickets.find(t => t.id === id);
    if (!ticket || ticket.channelId !== channelId || ticket.status === 'creating') throw new UserError('Ticket não encontrado neste canal.');
    const channel = await this.channel(channelId), member = await this.member(actorId);
    if (!channel.permissionsFor(member)?.has(P.ViewChannel) || (!ticketStaff(member, ticket) && (staffOnly || ticket.ownerId !== actorId))) {
      throw new UserError(staffOnly ? 'Ação restrita à equipe responsável pelo ticket.' : 'Ação restrita ao solicitante e à equipe responsável pelo ticket.');
    }
    if (ticket.kind === 'thread') {
      if (channel.type !== ChannelType.PrivateThread || channel.parentId !== ticket.parentChannelId) throw new UserError('Tópico de atendimento inválido.');
      if (!ticketStaff(member, ticket)) await channel.members.fetch(actorId);
    } else if (channel.type !== ChannelType.GuildText) throw new UserError('Canal do atendimento inválido.');
    return { ticket, channel, member };
  }
  async addParticipant(id: string, channelId: string, actorId: string, userId: string): Promise<boolean> {
    snowflake(userId, 'Pessoa');
    return this.exclusive(`ticket:${id}`, async () => {
      const { ticket } = await this.getAuthorized(id, channelId, actorId, true);
      if (ticket.department === 'denuncia') throw new UserError('Denúncias não permitem convidados.');
      if (ticket.status !== 'open') throw new UserError('Só é possível adicionar pessoas a um atendimento em andamento.');
      await this.member(userId);
      if (userId === ticket.ownerId || userId === actorId) throw new UserError('Essa pessoa já participa do atendimento.');
      const existing = ticket.participants?.find(p => p.userId === userId);
      if (existing?.removalPendingBy) throw new UserError('A remoção dessa pessoa está em andamento. Tente novamente em instantes.');
      if (existing && !existing.pending) return false;
      if (!existing && (ticket.participants?.length ?? 0) >= 20) throw new UserError('Este atendimento já possui 20 pessoas adicionadas.');
      // Salva a autorização antes do Discord: um timeout pode ter aplicado o acesso.
      await this.store.transact(s => {
        const t = s.tickets.find(t => t.id === id)!;
        t.participants ??= [];
        const p = t.participants.find(p => p.userId === userId);
        if (p) { p.addedBy = actorId; p.addedAt = Date.now(); }
        else t.participants.push({ userId, addedBy: actorId, addedAt: Date.now(), pending: true });
      });
      await this.completeParticipant(id, userId);
      return true;
    });
  }
  private async completeParticipant(id: string, userId: string): Promise<void> {
    const saved = this.store.snapshot().tickets.find(t => t.id === id);
    const participant = saved?.participants?.find(p => p.userId === userId && p.pending && !p.removalPendingBy);
    if (!saved || !participant || saved.status !== 'open') return;
    // Reconfere a equipe antes de completar convites interrompidos por falhas.
    const { ticket, channel } = await this.getAuthorized(id, saved.channelId!, participant.addedBy, true);
    const member = await this.member(userId);
    if (channel.type === ChannelType.PrivateThread) {
      const route = this.store.snapshot().config.routes[ticket.department];
      if (route.parentChannelId !== ticket.parentChannelId) throw new UserError('A central antiga foi alterada. Confira o atendimento antes de adicionar pessoas.');
      const parent = await this.textChannel(ticket.parentChannelId!);
      assertHub(parent, this.guildId, this.client.user!.id, ticket.department, route);
      await grantHubAccess(member, route, ticket.department);
      if (channel.archived) await channel.setArchived(false, 'Adicionar participante ao atendimento em andamento');
      await channel.members.add(userId);
    } else if (channel.type === ChannelType.GuildText) {
      await channel.permissionOverwrites.edit(userId, {
        ViewChannel: true, ReadMessageHistory: true, SendMessages: true, EmbedLinks: true, AttachFiles: true, AddReactions: true,
        MentionEveryone: false, CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
      }, { reason: `Participante adicionado ao ticket pela equipe (${participant.addedBy})` });
    } else throw new UserError('Canal de atendimento inválido.');
    await this.store.transact(s => {
      const t = s.tickets.find(t => t.id === id)!;
      delete t.participants!.find(p => p.userId === userId)!.pending;
      delete t.controlsVersion;
    });
    log('ticket_participant_added', { userId, channelId: channel.id, action: `addedBy:${participant.addedBy}` });
    await this.refreshTicketCard(id, channel);
  }
  async removeParticipant(id: string, channelId: string, actorId: string, userId: string): Promise<boolean> {
    snowflake(userId, 'Pessoa');
    return this.exclusive(`ticket:${id}`, async () => {
      const { ticket, channel } = await this.getAuthorized(id, channelId, actorId, true);
      if (ticket.department === 'denuncia') throw new UserError('Denúncias não permitem convidados.');
      if (ticket.status !== 'open') throw new UserError('Só é possível remover pessoas de um atendimento em andamento.');
      const participant = ticket.participants?.find(p => p.userId === userId);
      if (!participant) return false;
      if (!participant.removalPendingBy) {
        await this.store.transact(s => { s.tickets.find(t => t.id === id)!.participants!.find(p => p.userId === userId)!.removalPendingBy = actorId; });
      }
      await this.completeParticipantRemoval(id, channel, userId);
      await this.refreshTicketCard(id, channel);
      return true;
    });
  }
  private async completeParticipantRemoval(id: string, channel: TextChannel | ThreadChannel, userId: string): Promise<void> {
    const t = this.store.snapshot().tickets.find(item => item.id === id);
    const removedBy = t?.participants?.find(p => p.userId === userId)?.removalPendingBy;
    if (!t || t.status !== 'open' || !removedBy) return;
    const reason = `Acesso de participante removido pela equipe (${removedBy})`;
    if (channel.type === ChannelType.PrivateThread) {
      if (t.kind !== 'thread' || channel.parentId !== t.parentChannelId) throw new UserError('Tópico de atendimento inválido.');
      if (channel.archived) await channel.setArchived(false, reason);
      try { await channel.members.remove(userId, reason); }
      catch (error) { if ((error as { code?: number }).code !== 10007) throw error; }
    } else if (channel.type === ChannelType.GuildText) {
      if (t.kind === 'thread') throw new UserError('Canal de atendimento inválido.');
      if (channel.permissionOverwrites.cache.has(userId)) await channel.permissionOverwrites.delete(userId, reason);
    } else throw new UserError('Canal de atendimento inválido.');
    await this.store.transact(s => {
      const current = s.tickets.find(item => item.id === id)!;
      current.participants = current.participants!.filter(p => p.userId !== userId);
      delete current.controlsVersion;
    });
    log('ticket_participant_removed', { userId, channelId: channel.id, action: `removedBy:${removedBy}` });
  }
  private async refreshTicketCard(id: string, channel: TextChannel | ThreadChannel): Promise<void> {
    try {
      const current = this.store.snapshot().tickets.find(t => t.id === id)!;
      if (current.status !== 'open' || !current.messageId || current.controlsVersion === ticketControlsVersion) return;
      const message = await channel.messages.fetch(current.messageId);
      if (message.author.id !== this.client.user!.id) throw new UserError('Os controles do ticket não pertencem a este bot.');
      const { components, embeds } = introduction(current);
      await message.edit({ components, embeds, allowedMentions: none });
      await this.store.transact(s => { s.tickets.find(t => t.id === id)!.controlsVersion = ticketControlsVersion; });
      log('ticket_controls_updated', { channelId: channel.id, messageId: message.id });
    } catch (error) { log('ticket_participant_card_pending', { channelId: channel.id, code: errorCode(error) }, 'warn'); }
  }
  async claim(id: string, channelId: string, actorId: string): Promise<void> {
    return this.exclusive(`ticket:${id}`, async () => {
      const { ticket, channel } = await this.getAuthorized(id, channelId, actorId, true);
      if (ticket.status !== 'open') throw new UserError('Esse ticket já está sendo encerrado ou foi encerrado.');
      if (ticket.claimedBy && ticket.claimedBy !== actorId) throw new UserError('Outro integrante da equipe já assumiu esse atendimento.');
      if (channel.type === ChannelType.PrivateThread) {
        if (channel.archived) await channel.setArchived(false, 'Retomar atendimento ativo');
        // A equipe acessa por Gerenciar tópicos no setor, sem convite permanente adicional.
      }
      await this.store.transact(s => { s.tickets.find(t => t.id === id)!.claimedBy = actorId; });
      ticket.claimedBy = actorId;
      if (ticket.messageId) await (await channel.messages.fetch(ticket.messageId)).edit(introduction(ticket));
      log('ticket_claimed', { userId: actorId, channelId });
    });
  }
  async close(id: string, channelId: string, actorId: string, reason: string): Promise<void> {
    return this.exclusive(`ticket:${id}`, async () => {
      const { ticket, channel } = await this.getAuthorized(id, channelId, actorId, true);
      if (ticket.status === 'closed') return;
      reason = text(reason, 500, 'Motivo', 0) || 'Atendimento concluído.';
      if (ticket.status !== 'closing') {
        for (const participant of ticket.participants ?? []) {
          if (participant.removalPendingBy) await this.completeParticipantRemoval(id, channel, participant.userId);
        }
        await this.store.transact(s => { Object.assign(s.tickets.find(t => t.id === id)!, { status: 'closing', closedBy: actorId, closedAt: Date.now(), reason }); });
      }
      await this.finishClose(id);
    });
  }
  private async finishClose(id: string): Promise<void> {
    let ticket = this.store.snapshot().tickets.find(t => t.id === id)!;
    const c = this.store.snapshot().config;
    const channel = await this.channel(ticket.channelId!);
    const isThread = ticket.kind === 'thread';
    if (isThread) {
      if (channel.type !== ChannelType.PrivateThread || channel.parentId !== ticket.parentChannelId) throw new UserError('Tópico de atendimento inválido.');
      if (channel.archived) await channel.setArchived(false, 'Concluir encerramento pendente');
      await channel.setLocked(true, 'Encerrar atendimento sem excluir a conversa');
    } else {
      if (channel.type !== ChannelType.GuildText) throw new UserError('Canal de atendimento inválido.');
      // Compatibilidade: canais antigos mantêm seu histórico e permissões.
      const participants = ticket.participants?.filter(p => !p.pending || channel.permissionOverwrites.cache.get(p.userId)?.allow.has(P.ViewChannel)).map(p => p.userId);
      await channel.edit({ name: `fechado-${ticket.department}-${ticket.id.slice(0, 6)}`, permissionOverwrites: ticketOverwrites(this.guildId, this.client.user!.id, ticket.ownerId, ticket.roleIds, true, participants), reason: 'Encerramento de ticket com histórico preservado' });
      const parent = await (await this.guild()).channels.fetch(c.closedCategoryId, { force: true });
      if (!parent || parent.type !== ChannelType.GuildCategory) throw new UserError('Categoria de arquivamento indisponível. O canal já foi bloqueado e o histórico foi preservado.');
      const allChannels = await (await this.guild()).channels.fetch();
      // Categorias do Discord comportam 50 canais. Se lotar, fica fechado na categoria atual.
      if (channel.parentId !== parent.id && allChannels.filter(ch => ch?.parentId === parent.id).size < 50) await channel.setParent(parent.id, { lockPermissions: false, reason: 'Arquivar atendimento encerrado' });
    }
    ticket = { ...ticket, status: 'closed' };
    if (ticket.messageId) {
      try { await (await channel.messages.fetch(ticket.messageId)).edit(introduction(ticket)); }
      catch (e) { if ((e as { code?: number }).code !== 10008) throw e; }
    }
    // Arquivar depois de editar a mensagem evita a reabertura implícita causada pelo envio.
    if (channel.type === ChannelType.PrivateThread) await channel.edit({ archived: true, locked: true, invitable: false, reason: 'Conversa preservada em tópico privado arquivado' });
    if (!ticket.logMessageId) {
      const logs = ticket.department === 'denuncia' ? await this.reportLog(c) : await this.textChannel(c.logChannelId);
      const guild = await this.guild();
      if (logs.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel)) throw new UserError('O registro não foi enviado: o canal de logs deixou de ser privado. O histórico continua no ticket.');
      const recent = await logs.messages.fetch({ limit: 50 });
      const old = recent.find(m => m.author.id === this.client.user!.id && isClosedTicketRecord(m, ticket.id));
      const sent = old ?? await logs.send({ ...closedTicketRecord(ticket, channel.id), nonce: `close${ticket.id}`, enforceNonce: true });
      ticket.logMessageId = sent.id;
    }
    if (!ticket.kind && this.archiveChannelId) ticket.archivePending = true;
    await this.store.transact(s => { Object.assign(s.tickets.find(t => t.id === id)!, ticket); });
    log('ticket_closed', { userId: ticket.closedBy, channelId: channel.id });
  }
  async archiveClosed(): Promise<void> {
    if (!this.archiveChannelId || this.locks.has('archive')) return;
    await this.exclusive('archive', async () => {
      const pending = this.store.snapshot().tickets.filter(t => t.status === 'closed' && t.archivePending);
      for (const t of pending) {
        if (t.archiveNextAttempt && t.archiveNextAttempt > Date.now()) continue;
        try {
          const config = this.store.snapshot().config;
          const report = t.department === 'denuncia';
          const logId = report ? (await this.reportLog(config)).id : config.logChannelId;
          const destination = report ? logId : this.archiveChannelId;
          const permitted = report ? t.roleIds : (await (await this.guild()).roles.fetch())
            .filter(role => !role.managed && role.name === 'Administrador' && role.permissions.has(P.Administrator)).map(role => role.id);
          // Uma queda após DELETE pode ocorrer antes de gravarmos a conclusão.
          if (t.archiveRemovalApproved && t.archiveMessageId && t.channelId) {
            const exists = await this.client.channels.fetch(t.channelId, { force: true }).catch(e => {
              if (e.code === 10003) return null;
              throw e;
            });
            if (!exists) {
              await this.store.transact(s => {
                const saved = s.tickets.find(item => item.id === t.id)!;
                delete saved.archivePending;
                delete saved.archiveRemovalApproved;
                delete saved.archiveFailures;
                delete saved.archiveNextAttempt;
              });
              continue;
            }
          }
          const archiveMessageId = await archiveTicket(this.client.rest, this.guildId, this.client.user!.id, t, logId, destination, permitted, {
            workRoot: join(this.store.dir, 'archive-work'),
            approveRemoval: messageId => this.store.transact(s => {
              const saved = s.tickets.find(item => item.id === t.id)!;
              if (saved.archiveMessageId !== messageId) throw new Error('Arquivo inconsistente.');
              saved.archiveRemovalApproved = true;
            }),
            remember: messageId => this.store.transact(s => { s.tickets.find(item => item.id === t.id)!.archiveMessageId = messageId; }),
          });
          await this.store.transact(s => {
            const saved = s.tickets.find(item => item.id === t.id)!;
            saved.archiveMessageId = archiveMessageId;
            delete saved.archiveFailures;
            delete saved.archiveNextAttempt;
            delete saved.archivePending;
            delete saved.archiveRemovalApproved;
          });
          log('ticket_archived', { channelId: t.channelId, messageId: archiveMessageId });
        } catch (e) {
          await this.store.transact(s => {
            const saved = s.tickets.find(item => item.id === t.id)!;
            saved.archiveFailures = Math.min((saved.archiveFailures ?? 0) + 1, 8);
            const delay = Math.min(6 * 3_600_000, 300_000 * 2 ** (saved.archiveFailures - 1));
            saved.archiveNextAttempt = Date.now() + delay;
          });
          log('ticket_archive_pending', { channelId: t.channelId, code: errorCode(e) }, 'warn');
        }
      }
    });
  }
  async recover(): Promise<void> {
    const creating = this.store.snapshot().tickets.filter(t => t.status === 'creating');
    if (creating.length) {
      const channels = await (await this.guild()).channels.fetch();
      for (const t of creating) {
        if (t.kind === 'thread') {
          if (!await findThread(await this.textChannel(t.parentChannelId!), t)) continue;
        } else if (!channels.some(ch => ch?.type === ChannelType.GuildText && ch.topic === topic(t))) continue;
        try { await this.open(t.ownerId, t.department, t.subject, t.description); }
        catch (e) { log('ticket_recovery_pending', { channelId: t.channelId, code: errorCode(e) }, 'warn'); }
      }
    }
    for (const t of this.store.snapshot().tickets.filter(t => t.status === 'closing')) {
      try { await this.exclusive(`ticket:${t.id}`, () => this.finishClose(t.id)); }
      catch (e) { log('ticket_recovery_pending', { channelId: t.channelId, code: errorCode(e) }, 'warn'); }
    }
    for (const t of this.store.snapshot().tickets.filter(t => t.status === 'open' && ['pending', 'sending'].includes(t.notificationStatus ?? ''))) await this.notifyOpened(t.id);
    for (const t of this.store.snapshot().tickets.filter(t => t.status === 'open')) {
      for (const p of t.participants?.filter(p => p.pending || p.removalPendingBy) ?? []) {
        try {
          await this.exclusive(`ticket:${t.id}`, async () => {
            if (p.removalPendingBy) await this.completeParticipantRemoval(t.id, await this.channel(t.channelId!), p.userId);
            else await this.completeParticipant(t.id, p.userId);
          });
        } catch (error) { log('ticket_participant_pending', { channelId: t.channelId, code: errorCode(error) }, 'warn'); }
      }
      if (!t.messageId || (t.controlsVersion === ticketControlsVersion && !t.participants?.some(p => p.removalPendingBy))) continue;
      try { await this.exclusive(`ticket:${t.id}`, async () => this.refreshTicketCard(t.id, await this.channel(t.channelId!))); }
      catch (error) { log('ticket_controls_update_failed', { channelId: t.channelId, code: errorCode(error) }, 'warn'); }
    }
  }
}
