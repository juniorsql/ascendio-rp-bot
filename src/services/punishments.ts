import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, PermissionFlagsBits as P,
  SectionBuilder, SeparatorBuilder, TextDisplayBuilder, ThumbnailBuilder, type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { Env } from '../config/env.js';
import { safeText, text, UserError } from '../validation/input.js';
import { target } from './discord.js';

interface RecordData {
  playerId: string;
  avatar: string;
  gameId?: string;
  penalty: string;
  reason: string;
  authorId: string;
}
interface Preview {
  data: RecordData;
  expires: number;
  channelId: string;
  guildId: string;
  publishing: boolean;
}
const previews = new Map<string, Preview>();
const noMentions = { parse: [] as never[] };
const display = (value: string) => new TextDisplayBuilder().setContent(value);
const literal = (value: string) => '\x60' + safeText(value).replace(/\x60/g, '’').replace(/\s+/g, ' ').trim() + '\x60';
const brTime = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });

export function punishmentCard(data: RecordData, when: Date) {
  const ids = data.gameId ? `\n> **ID no jogo** · ${literal(data.gameId)}` : '';
  const header = display(`## NOVA PUNIÇÃO APLICADA\n> **Jogador punido** · <@${data.playerId}>${ids}\n> **ID do Discord** · ${literal(data.playerId)}`);
  const card = new ContainerBuilder().setAccentColor(0xb49a61)
    .addSectionComponents(new SectionBuilder().addTextDisplayComponents(header)
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(data.avatar).setDescription('Avatar do jogador')));
  for (const [label, value] of [
    ['📁 Punição', literal(data.penalty)], ['📋 Motivo', literal(data.reason)],
    ['🛡️ Aplicado por', `<@${data.authorId}>`], ['📅 Data da punição', literal(brTime.format(when) + ' (Brasília)')],
  ]) {
    card.addSeparatorComponents(new SeparatorBuilder().setDivider(true))
      .addTextDisplayComponents(display(`**${label}**\n${value}`));
  }
  return card;
}

type Interaction = ChatInputCommandInteraction | ButtonInteraction;
async function destination(i: Interaction, env: Env) {
  if (!i.guild || i.guildId !== env.guildId) throw new UserError('Use este comando no servidor da Ascendio.');
  if (!env.punishmentChannelId) throw new UserError('O canal de advertências ainda precisa ser configurado.');
  const member = await i.guild.members.fetch({ user: i.user.id, force: true });
  if (!member.permissions.has(P.ModerateMembers)) throw new UserError('Este registro exige a permissão de moderar membros.');
  const channel = await target(i.client, env.guildId, env.punishmentChannelId);
  if (!channel.permissionsFor(member)?.has([P.ViewChannel, P.SendMessages])) throw new UserError('Você precisa ter acesso de escrita ao canal de advertências.');
  return channel;
}

export async function punishmentInteraction(i: Interaction, env: Env) {
  for (const [id, draft] of previews) if (draft.expires <= Date.now() && !draft.publishing) previews.delete(id);
  if (i.isChatInputCommand()) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const channel = await destination(i, env);
    const player = i.options.getUser('jogador', true);
    if (player.bot) throw new UserError('Selecione um jogador.');
    const gameId = i.options.getString('id_jogo');
    const member = i.options.getMember('jogador');
    const avatar = member && 'displayAvatarURL' in member ? member.displayAvatarURL({ size: 128 }) : player.displayAvatarURL({ size: 128 });
    const data: RecordData = {
      playerId: player.id, avatar, authorId: i.user.id, gameId: gameId ? text(gameId, 40, 'ID no jogo') : undefined,
      penalty: text(i.options.getString('punicao', true), 90, 'Punição'), reason: text(i.options.getString('motivo', true), 450, 'Motivo'),
    };
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('punicao:confirmar:' + i.id).setLabel('Publicar punição').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('punicao:cancelar:' + i.id).setLabel('Cancelar').setStyle(ButtonStyle.Secondary),
    );
    previews.set(i.id, { guildId: env.guildId, channelId: channel.id, expires: Date.now() + 600_000, publishing: false, data });
    await i.editReply({ flags: MessageFlags.IsComponentsV2, components: [
      display(`**Prévia privada** · Confira os dados antes de publicar em <#${channel.id}>.`), punishmentCard(data, new Date()), buttons,
    ], allowedMentions: noMentions });
    return;
  }
  const [, action, id] = i.customId.split(':');
  const draft = id && previews.get(id);
  if (!draft || draft.guildId !== i.guildId || draft.data.authorId !== i.user.id) throw new UserError('Abra uma nova prévia com /punicao.');
  if (draft.publishing) throw new UserError('A publicação está em andamento.');
  if (action === 'cancelar') {
    previews.delete(id);
    await i.update({ components: [display('Registro cancelado.')] });
    return;
  }
  if (action !== 'confirmar') throw new UserError('Ação de punição inválida.');
  draft.publishing = true;
  try {
    await i.deferUpdate();
    const channel = await destination(i, env);
    if (channel.id !== draft.channelId) throw new UserError('O destino mudou. Abra uma nova prévia com /punicao.');
    const posted = await channel.send({ flags: MessageFlags.IsComponentsV2, components: [punishmentCard(draft.data, new Date())],
      allowedMentions: noMentions, nonce: id, enforceNonce: true });
    previews.delete(id);
    await i.editReply({ components: [display(`✅ Punição registrada. [Ver publicação](${posted.url})`)] });
  } catch (error) {
    // Um envio sem confirmação pode já ter chegado ao canal. Evita duplicá-lo.
    previews.delete(id);
    if (i.deferred) await i.editReply({ components: [display(error instanceof UserError ? error.message : 'Confira o canal de advertências antes de tentar novamente.')] });
    else throw error;
  }
}
