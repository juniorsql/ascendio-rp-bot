import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { Routes, type APIMessage, type REST } from 'discord.js';
import { archiveTicket } from '../src/tickets/archive.js';

test('divide mais de 36 MB, retoma resposta de envio perdida e confere todas as partes antes de apagar', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ascendio-archive-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bot = '2', guild = '1', dest = '44', channelId = '22', logId = '33';
  const ticket = { id: 'abcd1234567890123456', ownerId: '7', channelId, logMessageId: '30', status: 'closed', department: 'suporte' } as const;
  const author = { id: bot, username: 'bot' };
  const perms = [{ id: guild, type: 0, deny: '3072', allow: '0' }];
  const channel = { id: channelId, guild_id: guild, name: 'fechado-suporte-abcd12', type: 0, permission_overwrites: perms,
    topic: 'ascendio-ticket:v1:' + ticket.id + ':7:suporte' };
  const destination = { ...channel, id: dest };
  const record = { author, embeds: [{ title: 'Ticket encerrado', description: 'Histórico preservado: <#22>', footer: { text: 'Ticket: ' + ticket.id + ' • Suporte' } }] };
  const sizes = [16_400_000, 6_600_000, 6_700_000, 6_600_000];
  const files = sizes.map((size, i) => ({ id: String(80 + i), filename: 'foto' + i + '.bin', size, url: 'https://cdn.discordapp.com/attachments/22/' + (80 + i) + '/foto.bin' }));
  const history = [{ id: '10', author, content: 'Conversa de teste', embeds: [], attachments: files, timestamp: '2026-12-10', type: 0,
    components: [{ components: [{ custom_id: 'ticket:close:' + ticket.id, disabled: true }] }] }];
  let removed = false, lostReply = true, corrupt = true, originalReads = 0;
  const copies = new Map<string, Buffer>(), publicPosts = new Map<string, any>(), reads = new Map<string, number>();
  const rest = {
    get: async (route: string) => {
      if (route === Routes.channel(channelId)) return channel;
      if (route === Routes.channel(dest)) return destination;
      if (route === Routes.channelMessage(logId, '30')) return record;
      if (route === Routes.channelMessages(channelId)) return history;
      if (route === Routes.channelMessages(dest)) return [...publicPosts.values()].reverse();
      const post = publicPosts.get(route.split('/').at(-1)!);
      if (post) return post;
      throw Error(route);
    },
    post: async (route: string, data: any) => {
      assert.equal(route, Routes.channelMessages(dest));
      const id = String(100 + publicPosts.size), file = data.files[0], url = 'https://cdn.discordapp.com/attachments/44/' + id + '/' + file.name;
      assert.ok(file.data.length < 8_000_000);
      const post = { id, author, content: data.body.content, timestamp: new Date().toISOString(),
        attachments: [{ id, filename: file.name, size: file.data.length, url }] };
      copies.set(url, file.data);
      publicPosts.set(id, post);
      if (id === '101' && lostReply) { lostReply = false; throw Error('envio incerto'); }
      return post;
    },
    patch: async (_route: string, data: any) => { record.embeds = data.body.embeds; },
    delete: async () => { removed = true; },
  } as unknown as REST;
  t.mock.method(globalThis, 'fetch', async (raw: string | URL) => {
    const url = String(raw);
    const index = files.findIndex(a => a.url === url);
    let bytes: Buffer;
    if (index >= 0) {
      originalReads++; bytes = Buffer.alloc(sizes[index]!, index + 1);
    } else {
      bytes = copies.get(url)!; reads.set(url, (reads.get(url) ?? 0) + 1);
      if (corrupt && url.includes('/101/')) bytes = Buffer.alloc(bytes.length, 0);
    }
    // O CDN pode entregar o índice descomprimido ao fetch sem Content-Length.
    if (url.endsWith('.txt')) return new Response(new Uint8Array(bytes));
    return new Response(new Uint8Array(bytes), { headers: { 'content-length': String(bytes.length) } });
  });
  const run = () => archiveTicket(rest, guild, bot, ticket, logId, dest, [], { workRoot: root });
  await assert.rejects(run(), /envio incerto/);
  assert.equal(removed, false);
  await assert.rejects(run(), /archive_integrity/);
  assert.equal(removed, false);
  assert.ok(record.embeds[0]!.description.includes('<#22>'));
  corrupt = false;
  const indexId = await run();
  assert.ok(removed); assert.equal(originalReads, files.length);
  assert.ok(record.embeds[0]!.description.includes('/44/' + indexId + ')'));
  const firstFile = publicPosts.get('100').attachments[0].url;
  assert.equal(reads.get(firstFile), 1);
  const outputs = new Map<string, Uint8Array>();
  const indexContents = copies.get(publicPosts.get(indexId).attachments[0].url)!.toString('utf8');
  for (const post of publicPosts.values()) {
    if (post.id === indexId) continue;
    assert.ok(indexContents.includes('/44/' + post.id));
    for (const [name, bytes] of Object.entries(unzipSync(copies.get(post.attachments[0].url)!))) {
      assert.ok(!outputs.has(name)); outputs.set(name, bytes);
    }
  }
  assert.match(Buffer.from(outputs.get('conversa.txt')!).toString(), /Conversa de teste/);
  assert.equal((JSON.parse(Buffer.from(outputs.get('mensagens.json')!).toString()) as APIMessage[]).length, 1);
  for (const [i, f] of files.entries()) {
    const pieces = [...outputs].filter(([name]) => name.startsWith('anexos/' + f.id + '-')).sort(([a], [b]) => a.localeCompare(b));
    assert.deepEqual(Buffer.concat(pieces.map(([, bytes]) => bytes)), Buffer.alloc(f.size, i + 1));
  }
});
