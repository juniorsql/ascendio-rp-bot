import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { Routes, type REST } from 'discord.js';
import { archiveTicket } from '../src/tickets/archive.js';

function fixture() {
  const t = { status: 'closed', department: 'denuncia', channelId: '22', logMessageId: '33', id: 'abcd1234567890123456', ownerId: '7', roleIds: ['8'] } as const;
  const source = { id: '22', guild_id: '1', name: 'fechado-denuncia-abcd12', type: 0, topic: 'ascendio-ticket:v1:' + t.id + ':7:denuncia',
    permission_overwrites: [{ id: '1', type: 0, deny: '3072', allow: '0' }] };
  const destination = { ...source, id: '44', permission_overwrites: [...source.permission_overwrites, { id: '8', type: 0, allow: '1024', deny: '0' }] };
  const author = { id: '2', username: 'bot' };
  const message = { id: '3', author, timestamp: '2026-12-07', content: 'Relato', embeds: [], attachments: [],
    components: [{ components: [{ custom_id: 'ticket:close:' + t.id, disabled: true }] }] };
  const record = { author, embeds: [{ title: 'Ticket encerrado', description: 'Histórico preservado: <#22>', footer: { text: 'Ticket: ' + t.id + ' • Denúncia' } }] };
  let uploaded: any, bytes: Buffer, deletes = 0, uploads = 0, changed = false, corrupt = false;
  const rest = {
    get: async (route: string) => {
      if (route === Routes.channel('22')) return source;
      if (route === Routes.channel('44')) return destination;
      if (route === Routes.channelMessage('44', '33')) return record;
      if (route === Routes.channelMessage('44', '55')) return uploaded;
      if (route === Routes.channelMessages('22')) return changed && uploads ? [message, { ...message, id: '6' }] : [message];
      throw Error(route);
    },
    post: async (route: string, data: any) => {
      assert.equal(route, Routes.channelMessages('44'));
      uploads++; bytes = data.files[0].data;
      assert.match(Buffer.from(unzipSync(bytes)['conversa.txt']!).toString(), /Relato/);
      uploaded = { id: '55', author, content: data.body.content, attachments: [{ url: 'https://cdn.discordapp.com/attachments/44/55/ticket.zip' }] };
      return uploaded;
    },
    patch: async (route: string, data: any) => {
      assert.equal(route, Routes.channelMessage('44', '33')); record.embeds = data.body.embeds;
    },
    delete: async (route: string) => {
      assert.equal(route, Routes.channel('22')); assert.match(record.embeds[0]!.description, /Abrir arquivo privado/); deletes++;
    },
  } as unknown as REST;
  return { source, destination, message, counts: () => [uploads, deletes], change: () => { changed = true; }, corrupt: () => { corrupt = true; },
    fetch: async () => new Response(new Uint8Array(corrupt ? Buffer.from('inválido') : bytes), { headers: { 'content-length': String(corrupt ? 9 : bytes.length) } }),
    run: () => archiveTicket(rest, '1', '2', t, '44', '44', ['8']) };
}
test('confere arquivo baixado e link no registro antes de remover o canal fechado', async t => {
  const f = fixture(); t.mock.method(globalThis, 'fetch', f.fetch);
  assert.equal(await f.run(), '55'); assert.deepEqual(f.counts(), [1, 1]);
});
test('preserva o canal se o arquivo remoto estiver corrompido', async t => {
  const f = fixture(); t.mock.method(globalThis, 'fetch', f.fetch); f.corrupt();
  await assert.rejects(f.run(), /archive_integrity/); assert.deepEqual(f.counts(), [1, 0]);
});
test('mensagem nova durante a conferência impede apagar o canal', async t => {
  const f = fixture(); t.mock.method(globalThis, 'fetch', f.fetch); f.change();
  await assert.rejects(f.run(), /archive_changed/); assert.deepEqual(f.counts(), [1, 0]);
});
test('bloqueia destino exposto e canal sem o marcador de encerramento', async () => {
  const f = fixture(); f.destination.permission_overwrites.push({ id: '99', type: 1, allow: '1024', deny: '0' });
  await assert.rejects(f.run(), /archive_access/); f.source.name = 'atendimento';
  await assert.rejects(f.run(), /archive_not_closed/); assert.deepEqual(f.counts(), [0, 0]);
});
