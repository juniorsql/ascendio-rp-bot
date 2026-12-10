import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { zipSync, unzipSync } from 'fflate';
import { Routes, type APIAttachment, type APIMessage, type REST } from 'discord.js';

const payloadLimit = 7_500_000;
const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
type Input = { name: string; path: string; size: number };
type Slice = Input & { offset: number; length: number };
type Receipt = { digest: string; size: number; since: number; post?: string; attachment?: string };
type Journal = Record<string, Receipt>;
interface Context {
  directory: string;
  rest: REST;
  guild: string;
  bot: string;
  ticket: string;
  department: string;
  destination: string;
  mark: string;
  ensureAccess(): Promise<void>;
}

function requireArchive(ok: unknown, code: string): asserts ok {
  if (!ok) throw Object.assign(new Error(code), { code });
}
async function optional<T>(fn: () => Promise<T>) {
  try { return await fn(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
async function atomic(path: string, data: string | Uint8Array) {
  await writeFile(path + '.tmp', data, { mode: 0o600 });
  await rename(path + '.tmp', path);
}
export function jobDirectory(root: string, ticket: string, mark: string, destination: string) {
  requireArchive(/^[a-f0-9]{20}$/.test(ticket) && /^[a-f0-9]{64}$/.test(mark) && /^\d+$/.test(destination), 'archive_ids');
  return join(root, ticket + '-' + destination + '-' + mark);
}
export async function hasArchiveJob(directory: string) {
  return !!(await optional(() => stat(directory)))?.isDirectory();
}
export async function clearArchiveJob(root: string, directory: string) {
  requireArchive(dirname(resolve(directory)) === resolve(root), 'archive_path');
  await rm(directory, { recursive: true, force: true });
}
function attachmentUrl(url: string) {
  const u = new URL(url);
  requireArchive(u.origin === 'https://cdn.discordapp.com' && u.pathname.startsWith('/attachments/'), 'archive_url');
  return u;
}
async function stageAttachment(directory: string, a: APIAttachment): Promise<Input> {
  requireArchive(/^\d+$/.test(a.id), 'archive_attachment');
  const path = join(directory, 'source-' + a.id);
  const proof = await optional(() => readFile(path + '.sha256', 'utf8'));
  let info = await optional(() => stat(path));
  if (info && proof) {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(path)) digest.update(chunk);
    if (digest.digest('hex') !== proof) info = undefined;
  }
  if (!info || !proof) {
    const r = await fetch(attachmentUrl(a.url), { redirect: 'error', signal: AbortSignal.timeout(180_000), headers: { 'Accept-Encoding': 'identity' } });
    requireArchive(r.ok && r.body && /^\d+$/.test(r.headers.get('content-length') ?? ''), 'archive_download');
    const digest = createHash('sha256');
    const hashStream = new Transform({ transform(chunk, _encoding, callback) {
      digest.update(chunk); callback(null, chunk);
    } });
    await pipeline(Readable.from(r.body as unknown as AsyncIterable<Uint8Array>), hashStream, createWriteStream(path + '.tmp', { mode: 0o600 }));
    info = await stat(path + '.tmp');
    requireArchive(info.size === Number(r.headers.get('content-length')), 'archive_incomplete');
    if (info.size !== a.size) {
      // O CDN também disponibiliza o PNG original quando a ficha informa o tamanho WebP.
      const file = await open(path + '.tmp', 'r');
      try {
        const start = Buffer.alloc(24), end = Buffer.alloc(8);
        requireArchive(info.size >= 32, 'archive_attachment');
        await file.read(start, 0, 24, 0); await file.read(end, 0, 8, info.size - 8);
        requireArchive(start.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && end.toString('hex') === '49454e44ae426082'
          && start.readUInt32BE(16) === a.width && start.readUInt32BE(20) === a.height, 'archive_attachment');
      } finally { await file.close(); }
    }
    await rename(path + '.tmp', path);
    await atomic(path + '.sha256', digest.digest('hex'));
  }
  return { name: 'anexos/' + a.id + '-' + a.filename.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(-110), path, size: info.size };
}
async function stageText(directory: string, name: string, content: string): Promise<Input> {
  const path = join(directory, name);
  if (!(await optional(() => stat(path)))) await atomic(path, content);
  return { name, path, size: (await stat(path)).size };
}
export function planParts(inputs: Input[], limit = payloadLimit): Slice[][] {
  const groups: Slice[][] = [];
  let group: Slice[] = [], used = 0;
  for (const input of inputs) {
    const count = Math.max(1, Math.ceil(input.size / limit));
    for (let i = 0; i < count; ++i) {
      const offset = i * limit, length = Math.min(limit, input.size - offset);
      if (group.length && (used + length > limit || group.length >= 100)) {
        groups.push(group); group = []; used = 0;
      }
      const name = count === 1 ? input.name : input.name + '.' + String(i + 1).padStart(3, '0');
      group.push({ ...input, name, offset, length }); used += length;
    }
  }
  if (group.length) groups.push(group);
  return groups;
}
async function makeZip(group: Slice[]) {
  const data: Record<string, Uint8Array> = {};
  for (const item of group) {
    const f = await open(item.path, 'r'), buffer = Buffer.alloc(item.length);
    try {
      let n = 0;
      while (n < buffer.length) {
        const { bytesRead } = await f.read(buffer, n, buffer.length - n, item.offset + n);
        requireArchive(bytesRead, 'archive_incomplete');
        n += bytesRead;
      }
    } finally { await f.close(); }
    data[item.name] = buffer;
  }
  const zip = zipSync(data, { level: 0, mtime: new Date(2000, 0, 1) });
  const copy = unzipSync(zip);
  for (const [name, bytes] of Object.entries(data)) requireArchive(copy[name] && hash(copy[name]) === hash(bytes), 'archive_zip');
  return Buffer.from(zip);
}

async function recoverPost(ctx: Context, tag: string, since: number) {
  const query = new URLSearchParams({ limit: '100' });
  for (;;) {
    const page = await ctx.rest.get(Routes.channelMessages(ctx.destination), { query }) as APIMessage[];
    const found = page.find(m => m.author.id === ctx.bot && m.content.split('\n').includes(tag));
    if (found) return found.id;
    if (page.length < 100 || Date.parse(page.at(-1)!.timestamp) < since - 120_000) return;
    query.set('before', page.at(-1)!.id);
  }
}

async function publishVerified(ctx: Context, journal: Journal, key: string, name: string, description: string, build: () => Promise<Buffer>) {
  const save = () => atomic(join(ctx.directory, 'receipts.json'), JSON.stringify(journal));
  let receipt = journal[key];
  const tag = '-# Referência: ' + ctx.ticket + '/' + ctx.mark + '/' + key;
  if (receipt && !receipt.post) {
    receipt.post = await recoverPost(ctx, tag, receipt.since);
    if (receipt.post) await save();
  }
  if (!receipt?.post) {
    const bytes = await build();
    const digest = hash(bytes);
    if (!receipt) {
      receipt = journal[key] = { size: bytes.length, digest, since: Date.now() };
      await save();
    }
    requireArchive(receipt.digest === digest && receipt.size === bytes.length, 'archive_local_changed');
    await ctx.ensureAccess();
    const content = description + '\n' + tag + '\n-# SHA-256: ' + digest;
    const post = await ctx.rest.post(Routes.channelMessages(ctx.destination), {
      body: { content, nonce: hash(tag).slice(0, 24), enforce_nonce: true, allowed_mentions: { parse: [] }, flags: 4096 },
      files: [{ name, data: bytes }],
    }) as APIMessage;
    receipt.post = post.id; await save();
  }
  const post = await ctx.rest.get(Routes.channelMessage(ctx.destination, receipt.post)) as APIMessage;
  const attachment = post.attachments[0];
  requireArchive(post.author.id === ctx.bot && post.content.split('\n').includes(tag) && attachment?.filename === name
    && attachment.size === receipt.size && post.content.includes('SHA-256: ' + receipt.digest), 'archive_integrity');
  if (receipt.attachment !== attachment.id) {
    const resp = await fetch(attachmentUrl(attachment.url), { redirect: 'error', signal: AbortSignal.timeout(60_000) });
    requireArchive(resp.ok && Number(resp.headers.get('content-length')) === receipt.size, 'archive_integrity');
    const bytes = Buffer.from(await resp.arrayBuffer());
    requireArchive(bytes.length === receipt.size && hash(bytes) === receipt.digest, 'archive_integrity');
    receipt.attachment = attachment.id; await save();
  }
  return receipt.post;
}

export async function publishArchiveParts(ctx: Context, messages: APIMessage[], plainText: string, limit = payloadLimit) {
  await mkdir(ctx.directory, { recursive: true, mode: 0o700 });
  const saved = await optional(() => readFile(join(ctx.directory, 'receipts.json'), 'utf8'));
  const receipts: Journal = saved ? JSON.parse(saved) : {};
  const inputs = [
    await stageText(ctx.directory, 'conversa.txt', plainText),
    await stageText(ctx.directory, 'mensagens.json', JSON.stringify(messages)),
  ];
  const attachments = messages.flatMap(m => m.attachments);
  for (const a of attachments) inputs.push(await stageAttachment(ctx.directory, a));
  const groups = planParts(inputs, limit);
  const links: string[] = [];
  let first = '';
  const heading = `**Arquivo • ${ctx.department} • ${ctx.ticket}**\n${messages.length} mensagens • ${attachments.length} anexos\n-# Conversa: ${ctx.mark}`;
  for (const [index, group] of groups.entries()) {
    const number = index + 1;
    const key = 'parte-' + number;
    const name = 'ticket-' + ctx.ticket + (groups.length > 1 ? '-' + key : '') + '.zip';
    const post = await publishVerified(ctx, receipts, key, name, heading + `\nParte ${number} de ${groups.length}`, () => makeZip(group));
    if (number === 1) first = post;
    links.push(`Parte ${number}: https://discord.com/channels/${ctx.guild}/${ctx.destination}/${post}`);
  }
  if (groups.length === 1) return first;
  const instructions = 'Baixe e extraia as partes na mesma pasta. Se um arquivo tiver extensões .001, .002 e seguintes, use Combinar arquivos no 7-Zip a partir do .001.';
  const index = [instructions, ...links].join('\r\n');
  const visible = links.join('\n');
  const description = heading + '\n**Índice do arquivo privado**\n' + (visible.length < 1200 ? visible : 'Abra o índice anexo para acessar as ' + groups.length + ' partes.');
  const indexId = await publishVerified(ctx, receipts, 'indice', 'indice-' + ctx.ticket + '.txt', description, async () => Buffer.from(index));
  requireArchive(receipts.indice?.digest === hash(index), 'archive_index_changed');
  // Um anexo de uma parte anterior pode ter sido removido durante a publicação das demais.
  for (const [key, receipt] of Object.entries(receipts)) {
    if (key === 'indice') continue;
    requireArchive(receipt.post && receipt.attachment, 'archive_integrity');
    const post = await ctx.rest.get(Routes.channelMessage(ctx.destination, receipt.post)) as APIMessage;
    requireArchive(post.author.id === ctx.bot && post.attachments.some(a => a.id === receipt.attachment && a.size === receipt.size), 'archive_integrity');
  }
  return indexId;
}
