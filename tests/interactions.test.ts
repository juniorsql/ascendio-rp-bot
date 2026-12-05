import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ChannelType, MessageFlags, OverwriteType, PermissionFlagsBits, PermissionsBitField, type Interaction, type GuildMember } from 'discord.js';
import { onInteraction, type Context } from '../src/commands/handler.js';
import { onMemberAdd } from '../src/events/welcome.js';
import { onMemberRemove } from '../src/events/departures.js';
import { Drafts, fingerprint } from '../src/services/drafts.js';
import { youtubeUrl } from '../src/validation/youtube.js';
import { Store } from '../src/services/store.js';
import { postEmbed } from '../src/templates/embeds.js';
import { videoMaxBytes } from '../src/services/publication-video.js';
const guildId = '123456789012345678', userId = '223456789012345678', channelId = '323456789012345678';
type Kind = 'command' | 'button' | 'modal' | 'select';
async function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(join(tmpdir(), 'ascendio-integration-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir); await store.init();
  const sent: any[] = [], replies: any[] = [];
  let bits = PermissionFlagsBits.ManageMessages;
  let authorChannelBits: bigint = PermissionFlagsBits.Administrator;
  let botChannelBits: bigint = PermissionFlagsBits.Administrator;
  const member = { id: userId, permissions: new PermissionsBitField(bits), roles: { cache: new Map() } };
  const botMember = { id: 'bot' };
  const guild = { id: guildId, members: { me: botMember, fetchMe: async () => botMember, fetch: async () => { member.permissions = new PermissionsBitField(bits); return member; } } };
  const channel = { id: channelId, type: ChannelType.GuildText, guildId, guild, permissionsFor: (who?: { id: string }) => new PermissionsBitField(who?.id === 'bot' ? botChannelBits : authorChannelBits), send: async (body: any) => { sent.push(body); return { id: '423456789012345678' }; } };
  const ctx = { store, drafts: new Drafts(), env: { guildId }, client: { channels: { fetch: async () => channel } } } as unknown as Context;
  const interaction = (kind: Kind, options: Record<string, any> = {}): Interaction => {
    const i: any = { user: { id: userId }, guildId, guild, replied: false, deferred: false,
      isChatInputCommand: () => kind === 'command', isButton: () => kind === 'button', isModalSubmit: () => kind === 'modal', isStringSelectMenu: () => kind === 'select', isUserSelectMenu: () => false, isRepliable: () => true, isFromMessage: () => false,
      reply: async (body: any) => { i.replied = true; replies.push(body); },
      editReply: async (body: any) => { replies.push(body); },
      followUp: async (body: any) => { replies.push(body); },
      deferReply: async (body: any) => { i.deferred = true; replies.push(body); },
      deferUpdate: async () => { i.deferred = true; },
      showModal: async (modal: any) => { replies.push(modal.toJSON()); },
      options: { getChannel: () => ({ id: channelId }), getString: () => 'comunicado' }, ...options,
    }; return i;
  };
  return { ctx, sent, replies, interaction, member, channel, setPermissions: (b: bigint) => { bits = b; }, setMentionPermissions: (author: boolean, bot: boolean) => {
    const base = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks;
    authorChannelBits = base | (author ? PermissionFlagsBits.MentionEveryone : 0n);
    botChannelBits = base | (bot ? PermissionFlagsBits.MentionEveryone : 0n);
  } };
}
test('prévia marca pessoas selecionadas e confirma o acesso ao destino antes de publicar', async t => {
  const f = await setup(t);
  const chosenId = '523456789012345678', unselectedId = '623456789012345678';
  const draft = f.ctx.drafts.create({ ownerId: userId, guildId, channelId, embeds: [{ title: 'Aviso', description: `<@${unselectedId}> @everyone` }] });
  const fetchMember = f.channel.guild.members.fetch;
  f.channel.guild.members.fetch = async (request?: { user: string }) => request?.user === chosenId
    ? { ...f.member, id: chosenId, user: { bot: false } } : fetchMember();
  const originalPermissions = f.channel.permissionsFor;
  let recipientCanView = true;
  f.channel.permissionsFor = who => !recipientCanView && who?.id === chosenId ? new PermissionsBitField(0n) : originalPermissions(who);
  f.setMentionPermissions(false, false);
  const pressPeople = () => onInteraction(f.interaction('button', { customId: `people:${draft.id}` }), f.ctx);
  const selectPeople = (ids: string[]) => onInteraction(f.interaction('modal', { customId: `people:edit:${draft.id}`, isFromMessage: () => true,
    fields: { getSelectedUsers: () => ids.length ? new Map(ids.map(id => [id, {}])) : null } }), f.ctx);
  const confirm = () => onInteraction(f.interaction('button', { customId: `confirm:${draft.id}` }), f.ctx);
  await pressPeople();
  assert.equal(f.replies.at(-1).components[0].component.type, 5);
  await selectPeople([chosenId]);
  assert.ok(f.replies.at(-1).content.includes(`<@${chosenId}>`));
  assert.deepEqual(f.replies.at(-1).allowedMentions.parse, []);
  assert.equal(f.sent.length, 0);
  await pressPeople();
  assert.deepEqual(f.replies.at(-1).components[0].component.default_values, [{ id: chosenId, type: 'user' }]);
  await selectPeople([]);
  assert.deepEqual(draft.notifyUserIds, []);
  await selectPeople([chosenId]);
  recipientCanView = false;
  await confirm();
  assert.match(f.replies.at(-1).content, /acesso ao canal de destino/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.ctx.store.snapshot().receipts.length, 0);
  recipientCanView = true;
  await confirm();
  assert.equal(f.sent[0].content, `<@${chosenId}>`);
  assert.deepEqual(f.sent[0].allowedMentions, { parse: [], users: [chosenId], roles: [], repliedUser: false });
  assert.equal(f.ctx.store.snapshot().audit.at(-1)?.action, 'publication_sent_users');
});
test('saídas persistem e o comando entrega o registro apenas ao dono, em resposta privada', async t => {
  const f = await setup(t);
  const memberId = '523456789012345678';
  const member = { id: memberId, user: { username: 'aluna_de_hogwarts', bot: false }, guild: { id: guildId } } as GuildMember;
  await onMemberRemove(member, f.ctx);
  const reopened = new Store(f.ctx.store.dir);
  await reopened.init();
  f.ctx.store = reopened;
  const command = (ownerId: string) => f.interaction('command', {
    commandName: 'saidas', guild: { id: guildId, ownerId }, options: { getInteger: () => null },
  });
  await onInteraction(command(memberId), f.ctx);
  assert.match(f.replies.at(-1).content, /privada para o dono/);
  assert.doesNotMatch(f.replies.at(-1).content, new RegExp(memberId));
  await onInteraction(command(userId), f.ctx);
  assert.equal(f.replies.at(-1).flags, MessageFlags.Ephemeral);
  assert.match(f.replies.at(-1).content, new RegExp(memberId));
  assert.equal(f.sent.length, 0);
});

test('avisos de saída só são enviados enquanto o canal está restrito', async t => {
  const f = await setup(t);
  const memberId = '523456789012345678';
  const botId = '623456789012345678';
  Object.assign(f.ctx.env, { clientId: botId, departureChannelId: channelId });
  const view = PermissionFlagsBits.ViewChannel;
  const overwrite = (id: string, type: OverwriteType, allow: bigint, deny: bigint) =>
    ({ id, type, allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny) });
  const overwrites = new Map([
    [guildId, overwrite(guildId, OverwriteType.Role, 0n, view)],
    [botId, overwrite(botId, OverwriteType.Member, view, 0n)],
  ]);
  Object.assign(f.channel, { permissionOverwrites: { cache: overwrites } });
  const member = { id: memberId, user: { username: 'aluna_de_hogwarts', bot: false }, guild: { id: guildId } } as GuildMember;
  await onMemberRemove(member, f.ctx);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].embeds[0].description, new RegExp(memberId));
  assert.deepEqual(f.sent[0].allowedMentions, { parse: [] });
  overwrites.set(userId, overwrite(userId, OverwriteType.Role, view, 0n));
  await onMemberRemove(member, f.ctx);
  assert.equal(f.sent.length, 1);
  assert.equal(f.ctx.store.snapshot().departures?.length, 2);
});

test('links do YouTube normalizam vídeos, Shorts e lives e recusam destinos falsos', () => {
  const expected = 'https://www.youtube.com/watch?v=abcdefghijk';
  for (const link of ['https://youtu.be/abcdefghijk?si=tracking', 'https://www.youtube.com/watch?v=abcdefghijk&list=abc', 'https://m.youtube.com/shorts/abcdefghijk', 'https://youtube.com/live/abcdefghijk', 'https://www.youtube.com/embed/abcdefghijk']) assert.equal(youtubeUrl(link), expected);
  assert.equal(youtubeUrl('https://youtu.be/abcdefghijk?t=30'), expected + '&t=30');
  assert.equal(youtubeUrl(' '), '');
  for (const link of ['http://youtube.com/watch?v=abcdefghijk', 'https://youtube.com.example.com/watch?v=abcdefghijk', 'https://user:pass@youtube.com/watch?v=abcdefghijk', 'https://youtube.com/playlist?list=abcdefghijk', 'https://youtube.com/watch?v=short', 'https://youtube.com:444/watch?v=abcdefghijk', 'not a link']) assert.throws(() => youtubeUrl(link));
});

test('YouTube aparece dentro do mesmo card na prévia e no único envio público', async t => {
  const f = await setup(t);
  const post = { kind: 'comunicado' as const, title: 'Trailer', description: 'Nossa história', image: 'https://example.com/banner.png', thumbnail: '', fields: [], imagePosition: 'top' as const };
  const draft = f.ctx.drafts.create({ ownerId: userId, guildId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  const original = fingerprint(draft);
  await onInteraction(f.interaction('button', { customId: `youtube:${draft.id}` }), f.ctx);
  assert.equal(f.replies.at(-1).custom_id, `youtube:edit:${draft.id}`);
  const modal = (value: string) => f.interaction('modal', { customId: `youtube:edit:${draft.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => value } });
  await onInteraction(modal('https://example.com/watch?v=abcdefghijk'), f.ctx);
  assert.equal(draft.youtube, undefined);
  await onInteraction(modal('https://youtu.be/abcdefghijk?si=tracking'), f.ctx);
  assert.notEqual(fingerprint(draft), original);
  const preview = f.replies.at(-1);
  assert.equal(preview.flags, MessageFlags.IsComponentsV2);
  assert.equal(preview.components[1].toJSON().components[0].items[0].media.url, post.image);
  const previewCard = preview.components[1].toJSON();
  assert.equal(previewCard.components.at(-2).items[0].media.url, 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
  assert.equal(previewCard.components.at(-1).components[0].label, 'Assistir no YouTube');
  assert.equal(previewCard.components.at(-1).components[0].url, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(f.sent.length, 0);
  await onInteraction(f.interaction('button', { customId: `confirm:${draft.id}` }), f.ctx);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].flags, MessageFlags.IsComponentsV2);
  assert.equal(f.sent[0].content, undefined);
  assert.deepEqual(f.sent[0].components[0].toJSON(), previewCard);
  assert.deepEqual(f.sent[0].allowedMentions.parse, []);
  assert.equal(f.sent[0].enforceNonce, true);
  assert.equal(f.ctx.store.snapshot().receipts[0]!.status, 'sent');
  assert.equal(f.ctx.store.snapshot().receipts[0]!.youtubeMessageId, undefined);
});

test('falha após enviar card com YouTube mantém reserva e impede duplicação', async t => {
  const f = await setup(t);
  const post = { kind: 'comunicado' as const, title: 'Trailer', description: 'Nossa história', image: '', thumbnail: '', fields: [] };
  const draft = f.ctx.drafts.create({ ownerId: userId, guildId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config), youtube: 'https://www.youtube.com/watch?v=abcdefghijk' });
  const send = f.channel.send;
  f.channel.send = async (body: any) => { await send(body); throw new Error('Unknown outcome'); };
  await onInteraction(f.interaction('button', { customId: `confirm:${draft.id}` }), f.ctx);
  assert.equal(f.sent.length, 1);
  assert.equal(f.ctx.store.snapshot().receipts[0]!.status, 'sending');
  assert.match(f.replies.at(-1).content, /reserva foi mantida/);
  await onInteraction(f.interaction('button', { customId: `confirm:${draft.id}` }), f.ctx);
  assert.equal(f.sent.length, 1); assert.equal(draft.busy, false);
});

test('YouTube remove link e mantém rascunho anterior se a prévia falhar', async t => {
  const f = await setup(t);
  const post = { kind: 'comunicado' as const, title: 'Trailer', description: 'Nossa história', image: '', thumbnail: '', fields: [] };
  const draft = f.ctx.drafts.create({ ownerId: userId, guildId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config), youtube: 'https://www.youtube.com/watch?v=abcdefghijk' });
  await onInteraction(f.interaction('modal', { customId: `youtube:edit:${draft.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => '' }, editReply: async () => { throw new Error('Preview failed'); } }), f.ctx);
  assert.ok(draft.youtube); assert.equal(draft.busy, false);
  await onInteraction(f.interaction('modal', { customId: `youtube:edit:${draft.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => '' } }), f.ctx);
  assert.equal(draft.youtube, ''); assert.equal(draft.layoutV2, true);
  assert.equal(f.sent.length, 0);
});

test('vídeo na prévia preserva o banner e é publicado como anexo próprio', async t => {
  const f = await setup(t);
  const post = { kind: 'comunicado' as const, title: 'Trailer', description: 'Abertura', image: 'https://example.com/banner.png', thumbnail: '', fields: [], imagePosition: 'top' as const };
  const d = f.ctx.drafts.create({ ownerId: userId, guildId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  const url = 'https://cdn.discordapp.com/ephemeral-attachments/123/456/trailer.mp4?ex=abcdef';
  const clip = Buffer.from('0000ftypmp42', 'ascii');
  const download = t.mock.method(globalThis, 'fetch', async () => new Response(Uint8Array.from(clip)));
  await onInteraction(f.interaction('button', { customId: `video:${d.id}` }), f.ctx);
  const modal = f.replies.at(-1);
  assert.equal(modal.components[0].component.type, 19);
  const upload = (size: number, fileUrl = url) => f.interaction('modal', {
    customId: modal.custom_id, isFromMessage: () => true,
    fields: { getUploadedFiles: () => ({ first: () => ({ id: '456', name: 'trailer.mp4', url: fileUrl, size, contentType: 'video/mp4' }) }) },
  });
  await onInteraction(upload(videoMaxBytes + 1), f.ctx);
  assert.match(f.replies.at(-1).content, /até 15 MB/);
  await onInteraction(upload(clip.length, 'https://example.com/trailer.mp4'), f.ctx);
  assert.equal(d.video, undefined);
  await onInteraction(upload(clip.length), f.ctx);
  const preview = f.replies.at(-1).components[1].toJSON();
  assert.equal(preview.components[0].items[0].media.url, post.image);
  assert.equal(preview.components.at(-1).items[0].media.url, url);
  assert.equal(download.mock.callCount(), 0);
  assert.equal(f.sent.length, 0);
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(download.mock.callCount(), 1);
  assert.equal(f.sent.length, 1);
  const published = f.sent[0];
  assert.deepEqual(published.files[0].attachment, clip);
  assert.equal(published.components[0].toJSON().components.at(-1).items[0].media.url, `attachment://${published.files[0].name}`);
  assert.deepEqual(published.allowedMentions.parse, []);
});

test('vídeo MOV mantém a extensão no anexo e aceita QuickTime sem ftyp', async t => {
  const f = await setup(t);
  const post = { kind: 'comunicado' as const, title: 'Trailer', description: 'Abertura', image: '', thumbnail: '', fields: [] };
  const draft = f.ctx.drafts.create({ ownerId: userId, guildId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  const url = 'https://cdn.discordapp.com/ephemeral-attachments/123/457/trailer.MOV';
  // Cabeçalhos QuickTime de teste com os átomos de metadados e mídia.
  const clip = Buffer.from('\x00\x00\x00\x09moov\x00\x00\x00\x00\x09mdat\x00', 'latin1');
  let bytes = Buffer.alloc(clip.length);
  t.mock.method(globalThis, 'fetch', async () => new Response(Uint8Array.from(bytes)));
  await onInteraction(f.interaction('modal', {
    customId: `video:edit:${draft.id}`, isFromMessage: () => true,
    fields: { getUploadedFiles: () => ({ first: () => ({ id: '457', name: 'trailer.MOV', url, size: clip.length, contentType: 'video/quicktime' }) }) },
  }), f.ctx);
  assert.equal(f.replies.at(-1).components[1].toJSON().components.at(-1).items[0].media.url, url);
  await onInteraction(f.interaction('button', { customId: `confirm:${draft.id}` }), f.ctx);
  assert.match(f.replies.at(-1).content, /MOV válido/);
  assert.equal(f.ctx.store.snapshot().receipts.length, 0);
  bytes = clip;
  await onInteraction(f.interaction('button', { customId: `confirm:${draft.id}` }), f.ctx);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0].files[0].attachment, clip);
  assert.equal(f.sent[0].files[0].name, 'ascendio-video.mov');
  assert.equal(f.sent[0].components[0].toJSON().components.at(-1).items[0].media.url, 'attachment://ascendio-video.mov');
});

test('fluxo /anuncio → modal → prévia privada → confirmação envia embed uma vez', async t => {
  const f = await setup(t);
  await onInteraction(f.interaction('command', { commandName: 'anuncio' }), f.ctx);
  assert.match(f.replies[0].custom_id, /^post:new:comunicado:/); assert.equal(f.sent.length, 0);
  const input: Record<string, string> = { title: 'Convocação acadêmica', description: 'Encontro amanhã. @everyone', image: '', thumbnail: '', fields: 'Local | Salão principal | sim' };
  await onInteraction(f.interaction('modal', { customId: f.replies[0].custom_id, fields: { getTextInputValue: (key: string) => input[key] } }), f.ctx);
  assert.equal(f.replies[1].flags, MessageFlags.Ephemeral);
  const preview = f.replies[2]; assert.equal(f.sent.length, 0); assert.match(preview.content, /PRÉVIA PRIVADA/);
  const customId = preview.components[0].toJSON().components[0].custom_id;
  await onInteraction(f.interaction('button', { customId }), f.ctx);
  assert.equal(f.sent.length, 1); assert.deepEqual(f.sent[0].allowedMentions.parse, []); assert.equal(f.sent[0].enforceNonce, true);
  assert.equal(f.sent[0].content, undefined);
  assert.ok(!f.sent[0].embeds[0].description.includes('@everyone')); assert.equal(f.ctx.store.snapshot().receipts[0]!.status, 'sent');
  await onInteraction(f.interaction('button', { customId }), f.ctx); assert.equal(f.sent.length, 1);
});

test('botões de URL são editados na prévia, sobrevivem a cor/conteúdo e só aparecem no envio confirmado', async t => {
  const f = await setup(t);
  const post = { kind: 'comunicado' as const, title: 'Discord oficial', description: 'Faça parte da comunidade.', image: '', thumbnail: '', fields: [] };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  await onInteraction(f.interaction('button', { customId: `links:${d.id}` }), f.ctx);
  const modal = f.replies.at(-1); assert.equal(modal.custom_id, `links:edit:${d.id}`);
  await onInteraction(f.interaction('modal', { customId: modal.custom_id, isFromMessage: () => true, fields: { getTextInputValue: () => 'Discord | https://discord.gg/exemplo' } }), f.ctx);
  assert.equal(f.sent.length, 0); assert.equal(d.links[0]!.label, 'Discord');
  const preview = f.replies.at(-1), link = preview.components.at(-1).toJSON().components[0];
  assert.equal(link.style, 5); assert.equal(link.url, 'https://discord.gg/exemplo');
  await onInteraction(f.interaction('button', { customId: `links:${d.id}` }), f.ctx);
  assert.match(f.replies.at(-1).components[0].components[0].value, /Discord \| https:/);
  await onInteraction(f.interaction('select', { customId: `theme:${d.id}`, values: [String(0x202f4b)] }), f.ctx);
  const input: Record<string,string> = { title: 'Convite atualizado', description: 'Conheça a comunidade.', image: '', thumbnail: '', fields: '' };
  await onInteraction(f.interaction('modal', { customId: `post:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: (key: string) => input[key] } }), f.ctx);
  assert.equal(d.links.length, 1); assert.equal(f.sent.length, 0);
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].embeds[0].title, input.title);
  assert.equal(f.sent[0].components.length, 1);
  assert.deepEqual(f.sent[0].components[0].toJSON().components.map((c: any) => [c.style,c.label,c.url,c.custom_id]), [[5,'Discord','https://discord.gg/exemplo',undefined]]);
});

test('deixar formulário de botões vazio remove links e funciona também na prévia de regras', async t => {
  const f = await setup(t), d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Regulamento' }], links: [{ label: 'Site', url: 'https://example.com' }] });
  await onInteraction(f.interaction('button', { customId: `links:${d.id}` }), f.ctx);
  await onInteraction(f.interaction('modal', { customId: `links:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => '' } }), f.ctx);
  assert.deepEqual(d.links, []); assert.equal(f.sent.length, 0);
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.deepEqual(f.sent[0].components, []);
});

test('URL inválida, excesso e edição por outro usuário não alteram rascunho nem publicam', async t => {
  const f = await setup(t), d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Teste' }], links: [{ label: 'Site', url: 'https://example.com' }] });
  const original = structuredClone(d.links);
  for (const value of ['Discord | javascript:alert(1)', Array(6).fill('Site | https://example.com').join('\n')]) {
    await onInteraction(f.interaction('modal', { customId: `links:edit:${d.id}`, fields: { getTextInputValue: () => value } }), f.ctx);
    assert.deepEqual(d.links, original); assert.equal(d.busy, false);
  }
  await onInteraction(f.interaction('button', { customId: `links:${d.id}`, user: { id: '923456789012345678' } }), f.ctx);
  assert.match(f.replies.at(-1).content, /outro administrador/);
  assert.deepEqual(d.links, original); assert.equal(f.sent.length, 0);
});

test('falha na atualização da prévia preserva botões anteriores', async t => {
  const f = await setup(t), d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Teste' }], links: [{ label: 'Antigo', url: 'https://example.com/' }] });
  await onInteraction(f.interaction('modal', { customId: `links:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => 'Novo | https://discord.gg/exemplo' }, editReply: async () => { throw new Error('Preview unavailable'); } }), f.ctx);
  assert.deepEqual(d.links, [{ label: 'Antigo', url: 'https://example.com/' }]);
  assert.equal(d.busy, false); assert.equal(f.sent.length, 0);
});

test('edição de botões em andamento bloqueia confirmação concorrente', async t => {
  const f = await setup(t), d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Teste' }] });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const pending = onInteraction(f.interaction('modal', { customId: `links:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => 'Site | https://example.com' }, deferUpdate: async () => { entered(); await gate; } }), f.ctx);
  await started;
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.match(f.replies.at(-1).content, /processada/); assert.equal(f.sent.length, 0);
  release(); await pending;
  assert.equal(d.links.length, 1); assert.equal(d.busy, false);
});

test('seleção de imagem no topo converte a prévia, preserva URL e publica banner acima do título', async t => {
  const f = await setup(t);
  const post = { kind: 'comunicado' as const, title: 'Convite', description: 'Faça parte da comunidade.', image: 'https://example.com/banner.png', thumbnail: '', fields: [] };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config), links: [{ label: 'Discord', url: 'https://discord.gg/exemplo' }] });
  await onInteraction(f.interaction('select', { customId: `layout:${d.id}`, values: ['top'] }), f.ctx);
  assert.equal(d.layoutV2, true); assert.equal(d.post!.imagePosition, 'top'); assert.equal(f.sent.length, 0);
  const preview = f.replies.at(-1);
  assert.equal(preview.flags, MessageFlags.IsComponentsV2); assert.equal(preview.content, null); assert.deepEqual(preview.embeds, []);
  const card = preview.components[1].toJSON();
  assert.equal(card.components[0].type, 12); assert.equal(card.components[1].content, '## Convite');
  assert.deepEqual(preview.allowedMentions.parse, []);
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
  assert.deepEqual(f.replies.at(-1).allowedMentions.parse, []);
  await onInteraction(f.interaction('select', { customId: `theme:${d.id}`, values: [String(0x202f4b)] }), f.ctx);
  const input: Record<string,string> = { title: 'Convite editado', description: 'Outra descrição.', image: post.image, thumbnail: '', fields: '' };
  await onInteraction(f.interaction('modal', { customId: `post:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: (key: string) => input[key] } }), f.ctx);
  assert.equal(d.post!.imagePosition, 'top'); assert.equal(d.links.length, 1);
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].flags, MessageFlags.IsComponentsV2);
  assert.equal(f.sent[0].content, undefined); assert.equal(f.sent[0].embeds, undefined);
  assert.equal(f.sent[0].components[0].toJSON().content, '@everyone');
  const published = f.sent[0].components[1].toJSON();
  assert.equal(published.components[0].type, 12); assert.equal(published.components[1].content, '## Convite editado');
  assert.equal(published.accent_color, 0x202f4b);
  assert.equal(f.sent[0].components.at(-1).toJSON().components[0].url, 'https://discord.gg/exemplo');
  assert.equal(f.replies.at(-1).content, null); assert.equal(f.replies.at(-1).components[0].toJSON().type, 10);
});

test('voltar imagem para baixo mantém formato compatível e cancelar limpa o card', async t => {
  const f = await setup(t), post = { kind: 'comunicado' as const, title: 'Teste', description: 'Descrição.', image: 'https://example.com/banner.png', thumbnail: '', fields: [] };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  for (const position of ['top','bottom']) await onInteraction(f.interaction('select', { customId: `layout:${d.id}`, values: [position] }), f.ctx);
  assert.equal(d.layoutV2, true); assert.equal(d.post!.imagePosition, 'bottom');
  assert.equal(f.replies.at(-1).components[1].toJSON().components.at(-1).type, 12);
  await onInteraction(f.interaction('button', { customId: `cancel:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 0); assert.equal(f.replies.at(-1).flags, MessageFlags.IsComponentsV2);
  assert.equal(f.replies.at(-1).content, null); assert.match(f.replies.at(-1).components[0].toJSON().content, /cancelada/);
});

test('falha na conversão da prévia não muda posição aprovada nem o formato do rascunho', async t => {
  const f = await setup(t), post = { kind: 'comunicado' as const, title: 'Teste', description: 'Descrição.', image: 'https://example.com/banner.png', thumbnail: '', fields: [] };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  await onInteraction(f.interaction('select', { customId: `layout:${d.id}`, values: ['top'], editReply: async () => { throw new Error('Preview unavailable'); } }), f.ctx);
  assert.equal(d.layoutV2, false); assert.equal(d.post!.imagePosition, undefined); assert.equal(d.busy, false); assert.equal(f.sent.length, 0);
});

test('texto grande e posição inválida são recusados sem truncar o conteúdo original', async t => {
  const f = await setup(t), post = { kind: 'comunicado' as const, title: 'Teste', description: 'a'.repeat(4000), image: 'https://example.com/banner.png', thumbnail: '', fields: [] };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  for (const value of ['top','outro']) await onInteraction(f.interaction('select', { customId: `layout:${d.id}`, values: [value] }), f.ctx);
  assert.equal(d.layoutV2, false); assert.equal(d.post!.description.length, 4000); assert.equal(d.post!.imagePosition, undefined); assert.equal(f.sent.length, 0);
});

test('separador final é configurado na prévia e preservado ao editar conteúdo/cor e publicar links', async t => {
  const f = await setup(t), post = { kind: 'comunicado' as const, title: 'Bem-vindos', description: 'Comunidade.', image: 'https://example.com/banner.png', thumbnail: '', fields: [], imagePosition: 'top' as const };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config), links: [{ label: 'Discord', url: 'https://discord.gg/exemplo' }] });
  await onInteraction(f.interaction('button', { customId: `closing:${d.id}` }), f.ctx);
  assert.equal(f.replies.at(-1).custom_id, `closing:edit:${d.id}`);
  await onInteraction(f.interaction('modal', { customId: `closing:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => '✨ Um novo capítulo espera por você.' } }), f.ctx);
  assert.equal(f.sent.length, 0); assert.equal(d.layoutV2, true);
  const card = f.replies.at(-1).components[1].toJSON();
  assert.equal(card.components.at(-2).type, 14); assert.match(card.components.at(-1).content, /novo capítulo/);
  assert.deepEqual(f.replies.at(-1).allowedMentions.parse, []);
  const input: Record<string,string> = { title: post.title, description: 'Texto editado.', image: post.image, thumbnail: '', fields: '' };
  await onInteraction(f.interaction('modal', { customId: `post:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: (key: string) => input[key] } }), f.ctx);
  await onInteraction(f.interaction('select', { customId: `theme:${d.id}`, values: [String(0x202f4b)] }), f.ctx);
  assert.match(d.post!.closingText!, /novo capítulo/);
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 1);
  const published = f.sent[0].components[0].toJSON();
  assert.equal(published.accent_color, 0x202f4b); assert.equal(published.components.at(-2).type, 14);
  assert.equal(published.components.at(-1).content, d.post!.closingText);
  assert.equal(f.sent[0].components.at(-1).toJSON().components[0].url, 'https://discord.gg/exemplo');
});

test('texto final vazio remove linha adicional e mantém formato compatível', async t => {
  const f = await setup(t), post = { kind: 'comunicado' as const, title: 'Teste', description: 'Descrição.', image: '', thumbnail: '', fields: [], closingText: 'Final.' };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  await onInteraction(f.interaction('button', { customId: `closing:${d.id}` }), f.ctx);
  assert.equal(f.replies.at(-1).components[0].components[0].value, 'Final.');
  await onInteraction(f.interaction('modal', { customId: `closing:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => '  ' } }), f.ctx);
  assert.equal(d.post!.closingText, ''); assert.equal(d.layoutV2, true);
  assert.deepEqual(f.replies.at(-1).components[1].toJSON().components.map((c: any) => c.type), [10,14,10]);
  assert.equal(f.sent.length, 0);
});

test('final inválido ou falha de atualização preservam texto anterior e não publicam', async t => {
  const f = await setup(t), post = { kind: 'comunicado' as const, title: 'Teste', description: 'Descrição.', image: '', thumbnail: '', fields: [], closingText: 'Anterior.' };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  await onInteraction(f.interaction('modal', { customId: `closing:edit:${d.id}`, fields: { getTextInputValue: () => 'a'.repeat(1501) } }), f.ctx);
  assert.equal(d.post!.closingText, 'Anterior.'); assert.equal(d.busy, false);
  await onInteraction(f.interaction('modal', { customId: `closing:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => 'Novo.' }, editReply: async () => { throw new Error('Preview unavailable'); } }), f.ctx);
  assert.equal(d.post!.closingText, 'Anterior.'); assert.equal(d.busy, false); assert.equal(f.sent.length, 0);
});

test('edição do separador bloqueia publicação concorrente', async t => {
  const f = await setup(t), post = { kind: 'comunicado' as const, title: 'Teste', description: 'Descrição.', image: '', thumbnail: '', fields: [] };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const pending = onInteraction(f.interaction('modal', { customId: `closing:edit:${d.id}`, isFromMessage: () => true, fields: { getTextInputValue: () => 'Final.' }, deferUpdate: async () => { entered(); await gate; } }), f.ctx);
  await started;
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 0); assert.match(f.replies.at(-1).content, /processada/);
  release(); await pending;
  assert.equal(d.post!.closingText, 'Final.'); assert.equal(d.busy, false);
});
test('usuário comum não abre modal e perda de permissão antes de confirmar bloqueia envio', async t => {
  const f = await setup(t); f.setPermissions(0n);
  await onInteraction(f.interaction('command', { commandName: 'evento' }), f.ctx);
  assert.match(f.replies[0].content, /Acesso restrito/); assert.equal(f.replies[0].flags, MessageFlags.Ephemeral);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Teste' }] });
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 0); assert.equal(f.ctx.store.snapshot().receipts.length, 0);
});
test('cancelamento remove a prévia sem publicar', async t => {
  const f = await setup(t); const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Teste' }] });
  await onInteraction(f.interaction('button', { customId: `cancel:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 0); assert.match(f.replies[0].content, /cancelada/);
  assert.throws(() => f.ctx.drafts.get(d.id, userId, guildId));
});
test('seleção de cor atualiza prévia e edição abre formulário com conteúdo existente', async t => {
  const f = await setup(t); const post = { kind: 'evento' as const, title: 'Cerimônia', description: 'Conteúdo aprovado.', image: '', thumbnail: '', fields: [] };
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, post, embeds: postEmbed(post, f.ctx.store.snapshot().config) });
  await onInteraction(f.interaction('select', { customId: `theme:${d.id}`, values: [String(0x202f4b)] }), f.ctx);
  assert.equal(d.embeds[0]!.color, 0x202f4b); assert.equal(f.sent.length, 0);
  await onInteraction(f.interaction('button', { customId: `edit:${d.id}` }), f.ctx);
  assert.equal(f.replies[1].components[0].components[0].value, 'Cerimônia');
});
test('URL inválida no formulário não cria publicação', async t => {
  const f = await setup(t); const input: Record<string, string> = { title: 'Título', description: 'Conteúdo', image: 'http://localhost/a.png', thumbnail: '', fields: '' };
  await onInteraction(f.interaction('modal', { customId: `post:new:comunicado:${channelId}`, fields: { getTextInputValue: (key: string) => input[key] } }), f.ctx);
  assert.match(f.replies.at(-1).content, /HTTPS/); assert.equal(f.sent.length, 0);
});
test('boas-vindas menciona somente o novo membro e ignora bots/outros servidores', async t => {
  const f = await setup(t); await f.ctx.store.transact(s => { s.config.welcomeChannelId = channelId; });
  const member = { id: userId, user: { bot: false }, guild: { id: guildId } } as GuildMember;
  await onMemberAdd(member, f.ctx);
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].content, `<@${userId}>`); assert.deepEqual(f.sent[0].allowedMentions, { parse: [], users: [userId] });
  await onMemberAdd({ ...member, user: { bot: true } } as GuildMember, f.ctx);
  await onMemberAdd({ ...member, guild: { id: 'outro' } } as GuildMember, f.ctx); assert.equal(f.sent.length, 1);
});
test('canal sem permissões do bot não recebe publicação', async t => {
  const f = await setup(t); f.channel.permissionsFor = () => new PermissionsBitField(0n);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Teste' }] });
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.match(f.replies[0].content, /O bot precisa/); assert.equal(f.sent.length, 0); assert.equal(d.busy, false);
});
test('confirmação em andamento impede cancelamento concorrente', async t => {
  const f = await setup(t); const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Teste' }] });
  let release!: () => void; const barrier = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
  const confirm = f.interaction('button', { customId: `confirm:${d.id}`, deferUpdate: async () => { entered(); await barrier; } });
  const pending = onInteraction(confirm, f.ctx); await enteredPromise;
  await onInteraction(f.interaction('button', { customId: `cancel:${d.id}` }), f.ctx);
  assert.match(f.replies[0].content, /processada/); release(); await pending; assert.equal(f.sent.length, 1);
});
test('configuração por formulário persiste identidade e regra aprovada', async t => {
  const f = await setup(t); f.setPermissions(PermissionFlagsBits.ManageGuild);
  const identity: Record<string, string> = { name: 'Ascendio RP • Comunidade', logo: 'https://example.com/brasao.png' };
  await onInteraction(f.interaction('modal', { customId: 'cfg:identity', fields: { getTextInputValue: (key: string) => identity[key] } }), f.ctx);
  assert.equal(f.ctx.store.snapshot().config.name, identity.name);
  assert.equal(f.ctx.store.snapshot().config.logo, identity.logo);
  const rule: Record<string, string> = { title: 'Regras gerais', body: 'Texto oficial fornecido pela administração.', official: 'sim' };
  await onInteraction(f.interaction('modal', { customId: 'cfg:rule:0', fields: { getTextInputValue: (key: string) => rule[key] } }), f.ctx);
  assert.equal(f.ctx.store.snapshot().config.rules[0]!.official, true);
  const reopened = new Store(f.ctx.store.dir); await reopened.init(); assert.equal(reopened.snapshot().config.rules[0]!.content, rule.body);
  assert.equal(f.sent.length, 0);
});
test('configuração que excederia os limites na recepção é rejeitada antes de salvar', async t => {
  const f = await setup(t); f.setPermissions(PermissionFlagsBits.ManageGuild);
  const original = f.ctx.store.snapshot().config.welcomeText;
  const values: Record<string, string> = { title: 'Bem-vindo', body: '{membro}'.repeat(300) };
  await onInteraction(f.interaction('modal', { customId: 'cfg:welcome', fields: { getTextInputValue: (key: string) => values[key] } }), f.ctx);
  assert.match(f.replies.at(-1).content, /4096/); assert.equal(f.ctx.store.snapshot().config.welcomeText, original);
});
test('publicação de regras exige confirmação e preserva aviso de demonstração', async t => {
  const f = await setup(t);
  await onInteraction(f.interaction('command', { commandName: 'regras' }), f.ctx);
  const preview = f.replies[1]; assert.equal(preview.embeds.length, 8); assert.equal(f.sent.length, 0);
  const customId = preview.components[0].toJSON().components[0].custom_id;
  await onInteraction(f.interaction('button', { customId }), f.ctx);
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].embeds.length, 8);
  for (const embed of f.sent[0].embeds) assert.match(embed.description, /NÃO OFICIAL/);
});
test('everyone começa desligado e sua ativação só notifica após confirmação', async t => {
  const f = await setup(t); f.setMentionPermissions(true, true);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Convocação' }] });
  assert.equal(d.notifyEveryone, false);
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
  assert.equal(d.notifyEveryone, true); assert.equal(f.sent.length, 0);
  assert.match(f.replies[0].content, /@everyone ATIVADO/);
  assert.deepEqual(f.replies[0].allowedMentions.parse, []);
  const buttons = f.replies[0].components[0].toJSON().components;
  assert.ok(buttons.some((b: any) => b.label === 'Desativar @everyone'));
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].content, '@everyone');
  assert.deepEqual(f.sent[0].allowedMentions, { parse: ['everyone'], users: [], roles: [], repliedUser: false });
  assert.ok(f.ctx.store.snapshot().audit.some(a => a.action === 'publication_sent_everyone'));
});
test('everyone pode ser desativado antes de publicar', async t => {
  const f = await setup(t); f.setMentionPermissions(true, true);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Convocação' }] });
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
  // Desativar permanece possível mesmo se a permissão de menção for removida.
  f.setMentionPermissions(false, false);
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
  assert.equal(d.notifyEveryone, false);
  await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
  assert.equal(f.sent[0].content, undefined); assert.deepEqual(f.sent[0].allowedMentions.parse, []);
});
test('everyone exige permissão do autor no canal, além de ser publicador', async t => {
  const f = await setup(t); f.setMentionPermissions(false, true);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Convocação' }] });
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
  assert.equal(d.notifyEveryone, false); assert.equal(f.sent.length, 0); assert.equal(d.busy, false);
  assert.match(f.replies.at(-1).content, /você precisa de Mencionar todos/);
});
test('everyone exige permissão do bot no canal', async t => {
  const f = await setup(t); f.setMentionPermissions(true, false);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Convocação' }] });
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
  assert.equal(d.notifyEveryone, false); assert.equal(f.sent.length, 0);
  assert.match(f.replies.at(-1).content, /O bot precisa da permissão Mencionar todos/);
});
test('permissões de everyone são conferidas novamente ao confirmar', async t => {
  for (const [author, bot] of [[false, true], [true, false]]) {
    const f = await setup(t); f.setMentionPermissions(true, true);
    const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Convocação' }] });
    await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
    f.setMentionPermissions(author!, bot!);
    await onInteraction(f.interaction('button', { customId: `confirm:${d.id}` }), f.ctx);
    assert.equal(f.sent.length, 0); assert.equal(f.ctx.store.snapshot().receipts.length, 0); assert.equal(d.busy, false);
    assert.match(f.replies.at(-1).content, /Mencionar todos/);
  }
});
test('erro ao atualizar a prévia não ativa everyone silenciosamente', async t => {
  const f = await setup(t); f.setMentionPermissions(true, true);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Convocação' }] });
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}`, editReply: async () => { throw new Error('Prévia indisponível'); } }), f.ctx);
  assert.equal(d.notifyEveryone, false); assert.equal(f.sent.length, 0); assert.equal(d.busy, false);
});
test('alternar everyone não ultrapassa uma confirmação em andamento', async t => {
  const f = await setup(t); f.setMentionPermissions(true, true);
  const d = f.ctx.drafts.create({ guildId, ownerId: userId, channelId, embeds: [{ title: 'Convocação' }] });
  let release!: () => void; const barrier = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = onInteraction(f.interaction('button', { customId: `confirm:${d.id}`, deferUpdate: async () => { entered(); await barrier; } }), f.ctx);
  await started;
  await onInteraction(f.interaction('button', { customId: `notify:${d.id}` }), f.ctx);
  assert.equal(d.notifyEveryone, false); release(); await pending;
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].content, undefined);
});
