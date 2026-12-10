import { clearArchiveJob, hasArchiveJob, jobDirectory, publishArchiveParts } from './archive-parts.js';
import { createHash } from 'node:crypto';
import { zipSync, unzipSync } from 'fflate';
import { Routes, type APIMessage, type APITextChannel, type REST } from 'discord.js';
import type { Ticket } from './store.js';

type Closed = Pick<Ticket, 'status' | 'id' | 'ownerId' | 'department' | 'channelId' | 'logMessageId' | 'kind' | 'archiveMessageId'>;
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Object.assign(new Error(reason), { code: reason });
}
function trustedUrl(raw: string) {
  const url = new URL(raw);
  check(url.origin === 'https://cdn.discordapp.com' && url.pathname.startsWith('/attachments/'), 'archive_url');
  return url;
}
async function download(raw: string) {
  const response = await fetch(trustedUrl(raw), { redirect: 'error', signal: AbortSignal.timeout(60000) });
  check(response.ok && Number(response.headers.get('content-length')) <= 32_000_000, 'archive_download');
  const data = Buffer.from(await response.arrayBuffer());
  check(data.length > 0 && data.length === Number(response.headers.get('content-length')), 'archive_incomplete');
  return data;
}
async function history(rest: REST, id: string) {
  const result: APIMessage[] = [];
  for (;;) {
    const query = new URLSearchParams({ limit: '100' });
    if (result.length) query.set('before', result.at(-1)!.id);
    const page = await rest.get(Routes.channelMessages(id), { query }) as APIMessage[];
    result.push(...page);
    if (page.length < 100) return result.reverse();
  }
}
export function fingerprint(messages: APIMessage[]) {
  return sha(JSON.stringify(messages.map(m => [m.id, m.content, m.edited_timestamp, m.author.id, m.attachments.map(a => [a.id, a.filename, a.size]), m.components, m.sticker_items, m.thread?.id, m.embeds.map(e => [e.title, e.description, e.fields, e.footer])])));
}
export function checkDestination(ch: APITextChannel, guild: string, bot: string, authorized: string[]) {
  const rules = ch.permission_overwrites ?? [];
  check(ch.guild_id === guild && ch.type === 0 && rules.some(r => r.id === guild && (BigInt(r.deny) & 1024n))
    && rules.every(r => !(BigInt(r.allow) & 1024n) || (r.type === 1 ? r.id === bot : authorized.includes(r.id))), 'archive_access');
}
function assertClosed(c: APITextChannel, t: Closed, guild: string) {
  check(t.status === 'closed' && !t.kind && c.type === 0 && c.guild_id === guild && c.id === t.channelId
    && c.topic === `ascendio-ticket:v1:${t.id}:${t.ownerId}:${t.department}`
    && c.name === `fechado-${t.department}-${t.id.slice(0, 6)}`
    && c.permission_overwrites?.some(r => r.id === guild && (BigInt(r.deny) & 3072n) === 3072n), 'archive_not_closed');
}
export function transcript(messages: APIMessage[]) {
  return messages.map(m => {
    check(!m.thread && (m.content || m.attachments.length || m.embeds.length || m.components?.length || m.sticker_items?.length || ![0,19].includes(m.type)), 'archive_message_unavailable');
    return [`[${m.timestamp}] ${m.author.username} (${m.author.id}) • ${m.id}`, m.content,
      ...m.embeds.flatMap(e => [e.title, e.description, ...(e.fields ?? []).map(f => f.name + ': ' + f.value)]),
      ...m.attachments.map(a => 'Anexo ' + a.id + ' • ' + a.filename),
      ...(m.sticker_items ?? []).map(a => 'Figurinha: ' + a.name)].filter(Boolean).join('\n');
  }).join('\n\n');
}
async function build(messages: APIMessage[]) {
  const data: Record<string, Uint8Array> = { 'conversa.txt': Buffer.from(transcript(messages)), 'mensagens.json': Buffer.from(JSON.stringify(messages)) };
  let size = data['mensagens.json']!.length;
  for (const a of messages.flatMap(m => m.attachments)) {
    check(a.size + size < 28_000_000, 'archive_size');
    const buf = await download(a.url);
    // O Discord pode informar o tamanho da versão WebP e entregar o PNG original.
    if (buf.length !== a.size) {
      check(buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && buf.readUInt32BE(16) === a.width
        && buf.readUInt32BE(20) === a.height && buf.subarray(-8).toString('hex') === '49454e44ae426082'
        && sha(await download(a.url)) === sha(buf), 'archive_attachment');
    }
    size += buf.length;
    check(size < 28_000_000, 'archive_size');
    data['anexos/' + a.id + '-' + a.filename.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(-110)] = buf;
  }
  const zip = zipSync(data, { level: 0 });
  const copy = unzipSync(zip);
  for (const [name, buf] of Object.entries(data)) check(copy[name] && sha(copy[name]) === sha(buf), 'archive_zip');
  return { zip, digest: sha(zip) };
}

export async function archiveTicket(rest: REST, guild: string, bot: string, t: Closed, logId: string, destination: string, allowed: string[], options: { workRoot?: string; approveRemoval?: (id: string) => Promise<void>; local?: (zip: Uint8Array, messages: APIMessage[]) => Promise<void>; remember?: (id: string) => Promise<void> } = {}) {
  check(t.channelId && t.logMessageId && destination !== t.channelId && logId !== t.channelId, 'archive_ids');
  const id = t.channelId;
  const channel = async (cid: string) => await rest.get(Routes.channel(cid)) as APITextChannel;
  const recordRoute = Routes.channelMessage(logId, t.logMessageId);
  const record = await rest.get(recordRoute) as APIMessage;
  const card = record.embeds[0];
  check(card && record.author.id === bot && card.footer?.text.startsWith('Ticket: ' + t.id + ' • ') && card.title?.includes('encerrado') && card.description, 'archive_record');
  assertClosed(await channel(id), t, guild);
  checkDestination(await channel(destination), guild, bot, allowed);
  const messages = await history(rest, id);
  check(messages.some(m => m.author.id === bot && m.components?.some(row => 'components' in row && row.components.some(b => 'custom_id' in b && b.custom_id === 'ticket:close:' + t.id && 'disabled' in b && b.disabled))), 'archive_button');
  const mark = fingerprint(messages);
  const previous = card.description.match(/\[Abrir arquivo privado\]\(https:\/\/discord\.com\/channels\/(\d+)\/(\d+)\/(\d+)\)/);
  const directory = options.workRoot && jobDirectory(options.workRoot, t.id, mark, destination);
  const split = directory && ((!previous && !t.archiveMessageId) || await hasArchiveJob(directory));
  let archiveId: string, digest: string | undefined;
  if (!previous) check(card.description.includes('Histórico preservado: <#' + id + '>'), 'archive_target');
  if (previous) check(previous[1] === guild && previous[2] === destination && previous[3], 'archive_link');
  if (split && directory) {
    archiveId = await publishArchiveParts({
      directory, rest, guild, bot, ticket: t.id, department: t.department, destination, mark,
      ensureAccess: async () => checkDestination(await channel(destination), guild, bot, allowed),
    }, messages, transcript(messages));
    check(!previous || previous[3] === archiveId, 'archive_link');
    check(!t.archiveMessageId || t.archiveMessageId === archiveId, 'archive_changed');
  } else if (previous || t.archiveMessageId) {
    archiveId = previous?.[3] ?? t.archiveMessageId!;
    const post = await rest.get(Routes.channelMessage(destination, archiveId)) as APIMessage;
    check(post.author.id === bot && post.content.includes(t.id) && post.content.includes(mark), 'archive_changed');
    check(!post.content.includes('Índice do arquivo privado'), 'archive_missing_parts');
    digest = post.content.match(/SHA-256: ([a-f0-9]{64})/)?.[1] ?? '';
  } else {
    const built = await build(messages);
    await options.local?.(built.zip, messages);
    digest = built.digest;
    checkDestination(await channel(destination), guild, bot, allowed);
    const post = await rest.post(Routes.channelMessages(destination), {
      body: { content: `**Arquivo • ${t.department} • ${t.id}**\n${messages.length} mensagens • ${messages.flatMap(m => m.attachments).length} anexos\n-# Conversa: ${mark}\n-# SHA-256: ${digest}`, nonce: 'arc' + t.id, enforce_nonce: true, allowed_mentions: { parse: [] }, flags: 4096 },
      files: [{ name: 'ticket-' + t.id + '.zip', data: Buffer.from(built.zip) }],
    }) as APIMessage;
    archiveId = post.id;
  }
  if (!split) {
    const saved = await rest.get(Routes.channelMessage(destination, archiveId)) as APIMessage;
    check(saved.author.id === bot && saved.attachments[0] && sha(await download(saved.attachments[0].url)) === digest, 'archive_integrity');
  }
  if (!t.archiveMessageId) await options.remember?.(archiveId);
  const link = `[Abrir arquivo privado](https://discord.com/channels/${guild}/${destination}/${archiveId})`;
  if (!previous) {
    const description = card.description.replace('Histórico preservado: <#' + id + '>', 'Histórico: ' + link);
    check(description.includes(link), 'archive_card');
    await rest.patch(recordRoute, { body: { embeds: [{ ...card, description }], allowed_mentions: { parse: [] } } });
  }
  const verified = await rest.get(recordRoute) as APIMessage;
  check(verified.embeds[0]?.description?.includes(link), 'archive_card');
  checkDestination(await channel(destination), guild, bot, allowed);
  assertClosed(await channel(id), t, guild);
  check(fingerprint(await history(rest, id)) === mark, 'archive_changed');
  await options.approveRemoval?.(archiveId);
  await rest.delete(Routes.channel(id), { reason: 'Ticket encerrado com arquivo privado verificado: ' + archiveId });
  if (split && options.workRoot && directory) await clearArchiveJob(options.workRoot, directory);
  return archiveId;
}
