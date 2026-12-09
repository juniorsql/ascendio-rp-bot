import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags, PermissionFlagsBits as P, PermissionsBitField, type ButtonInteraction, type ChatInputCommandInteraction } from 'discord.js';
import type { Env } from '../src/config/env.js';
import { punishmentInteraction } from '../src/services/punishments.js';

test('punição exige confirmação privada do autor e revalida a moderação antes de publicar', async () => {
  const env = { guildId: 'guild', punishmentChannelId: 'canal' } as Env;
  let moderate = true;
  const posts: any[] = [], previews: any[] = [];
  const member = { permissions: { has: () => moderate } };
  const guild = { id: 'guild', members: { fetch: async () => member, me: {} } };
  const channel = { id: 'canal', type: 0, guildId: 'guild', guild, permissionsFor: () => new PermissionsBitField(P.Administrator),
    send: async (post: any) => { posts.push(post); return { url: 'https://discord.com/channels/1/2/3' }; } };
  const base = { user: { id: 'author' }, guildId: 'guild', guild, client: { channels: { fetch: async () => channel } } };
  function command(id: string) {
    return { ...base, id, isChatInputCommand: () => true,
      deferReply: async (v: any) => assert.equal(v.flags, MessageFlags.Ephemeral),
      options: { getUser: () => ({ id: 'player', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' }),
        getMember: () => null, getString: (name: string) => ({ id_jogo: 'AL42', punicao: 'Advertência verbal', motivo: 'Regra 2.4' })[name] },
      editReply: async (payload: any) => { previews.push(payload); } } as unknown as ChatInputCommandInteraction;
  }
  function button(id: string, action = 'confirmar', actor = 'author') {
    return { ...base, user: { id: actor }, customId: 'punicao:' + action + ':' + id, isChatInputCommand: () => false, deferred: true,
      deferUpdate: async () => {}, editReply: async () => {}, update: async () => {} } as unknown as ButtonInteraction;
  }
  await punishmentInteraction(command('a'), env);
  assert.equal(posts.length, 0);
  assert.equal(previews[0].flags, MessageFlags.IsComponentsV2);
  await assert.rejects(punishmentInteraction(button('a', 'confirmar', 'intruso'), env));
  await Promise.allSettled([punishmentInteraction(button('a'), env), punishmentInteraction(button('a'), env)]);
  assert.equal(posts.length, 1);
  const body = JSON.stringify(posts[0].components[0].toJSON());
  for (const expected of ['NOVA PUNIÇÃO APLICADA', '<@player>', 'AL42', 'Advertência verbal', 'Regra 2.4', '<@author>', 'Brasília', 'avatars/0.png']) assert.ok(body.includes(expected), expected);
  assert.deepEqual(posts[0].allowedMentions, { parse: [] });
  await punishmentInteraction(command('b'), env);
  await punishmentInteraction(button('b', 'cancelar'), env);
  await assert.rejects(punishmentInteraction(button('b'), env));
  await punishmentInteraction(command('c'), env);
  moderate = false;
  await punishmentInteraction(button('c'), env);
  assert.equal(posts.length, 1);
});
