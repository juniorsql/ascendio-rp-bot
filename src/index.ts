import { Client, Events, GatewayIntentBits, Options, ActivityType, Partials } from 'discord.js';
import { loadEnv } from './config/env.js';
import { Store } from './services/store.js';
import { Drafts } from './services/drafts.js';
import { onInteraction } from './commands/handler.js';
import { onMemberAdd } from './events/welcome.js';
import { onMemberRemove } from './events/departures.js';
import { joinRole, onMemberScreened, recoverJoinRoles } from './events/member-role.js';
import { register } from './utils/registration.js';
import { errorCode, log } from './logs/logger.js';
import { TicketStore, ticketSeed } from './tickets/store.js';
import { Tickets } from './tickets/service.js';
import { Allowlist, allowlistConfig } from './allowlist/service.js';
import { Referrals, referralConfig } from './services/referrals.js';
async function main(): Promise<void> {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major !== 24 || (minor ?? 0) < 17) throw new Error('NodeRuntimeMismatch: execute npm ci e npm start para usar o Node 24 incluído no projeto.');
  const env = loadEnv();
  const store = new Store(env.dataDir);
  await store.init({ welcomeChannelId: env.welcomeChannelId, logChannelId: env.logChannelId, adminRoleIds: env.adminRoleIds });
  if (process.env.WELCOME_MESSAGE_CONFIG) {
    const welcome: unknown = JSON.parse(process.env.WELCOME_MESSAGE_CONFIG);
    if (!welcome || typeof welcome !== 'object' || !('title' in welcome) || !('text' in welcome) || typeof welcome.title !== 'string' || typeof welcome.text !== 'string') {
      throw new Error('WELCOME_MESSAGE_CONFIG inválido. Informe title e text.');
    }
    const { title, text } = welcome;
    if (store.snapshot().config.welcomeTitle !== title || store.snapshot().config.welcomeText !== text) {
      await store.transact(state => {
        state.config.welcomeTitle = title;
        state.config.welcomeText = text;
        state.audit.push({ time: Date.now(), action: 'welcome_message_configured', userId: env.clientId });
      });
      log('welcome_message_configured', { guildId: env.guildId });
    }
  }
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
    partials: [Partials.GuildMember],
    allowedMentions: { parse: [], repliedUser: false },
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 0, ReactionManager: 0, GuildMemberManager: { maxSize: 20, keepOverLimit: member => member.id === member.client.user?.id }, UserManager: { maxSize: 50, keepOverLimit: user => user.id === user.client.user?.id }, PresenceManager: 0, GuildScheduledEventManager: 0, VoiceStateManager: 0 }),
    sweepers: { ...Options.DefaultSweeperSettings, users: { interval: 300, filter: () => user => user.id !== user.client.user?.id }, guildMembers: { interval: 300, filter: () => member => member.id !== member.client.user?.id } },
    rest: { timeout: 15_000, retries: 2 },
  });
  const ticketStore = new TicketStore(env.dataDir);
  await ticketStore.init(ticketSeed(process.env.TICKETS_CONFIG));
  const tickets = new Tickets(client, env.guildId, ticketStore, process.env.TICKETS_ARCHIVE_CHANNEL_ID);
  const alConfig = allowlistConfig(process.env.ALLOWLIST_CONFIG);
  const allowlist = alConfig ? new Allowlist(client, env.guildId, alConfig, env.dataDir) : undefined;
  await allowlist?.store.init();
  const refConfig = referralConfig(process.env.REFERRALS_CONFIG);
  const referrals = refConfig ? new Referrals(client, env.guildId, refConfig, env.dataDir) : undefined;
  await referrals?.init();
  const ctx = { client, env, store, drafts: new Drafts(), tickets, allowlist, referrals };
  let registered = false;
  client.once(Events.ClientReady, async ready => {
    if (ready.user.id !== env.clientId) { log('application_id_mismatch', {}, 'error'); await shutdown(1); return; }
    ready.user.setActivity(store.snapshot().config.name, { type: ActivityType.Watching });
    log('bot_online', { guildId: env.guildId, rssMB: Math.round(process.memoryUsage().rss / 1048576), nodeVersion: process.version });
    if (env.joinRoleId) {
      try { await joinRole(await client.guilds.fetch(env.guildId), env.joinRoleId); log('join_role_ready', { roleId: env.joinRoleId }); }
      catch (error) { log('join_role_setup_failed', { roleId: env.joinRoleId, code: errorCode(error) }, 'error'); }
    }
    if (env.register && !registered) {
      try { await register(env); registered = true; } catch (error) { log('registration_failed', { code: errorCode(error) }, 'error'); }
    }
    if (referrals) {
      try { log('referrals_ready', { messageId: await referrals.ensurePanel() }); }
      catch (error) { log('referrals_setup_failed', { code: errorCode(error) }, 'error'); }
    }
    if (allowlist) {
      const resetRequest = process.env.ALLOWLIST_RESET_OWNER_TEST;
      if (resetRequest) {
        try {
          await allowlist.resetOwnerTest(resetRequest);
        } catch (error) {
          log('allowlist_owner_test_reset_failed', { code: errorCode(error) }, 'error');
        }
      }
      try { log('allowlist_ready', { messageId: await allowlist.ensurePanel() }); }
      catch (error) { log('allowlist_setup_failed', { code: errorCode(error) }, 'error'); }
      try { log('allowlist_queue_ready', { messageId: await allowlist.ensureQueuePanel() }); }
      catch (error) { log('allowlist_queue_setup_failed', { code: errorCode(error) }, 'error'); }
      void allowlist.refreshActiveReviews().catch(error => log('allowlist_review_upgrade_failed', { code: errorCode(error) }, 'warn'));
    }
    try { await recoverJoinRoles(ctx); }
    catch (error) { log('join_role_recovery_failed', { guildId: env.guildId, code: errorCode(error) }, 'error'); }
    if (ticketStore.snapshot().config.panelChannelId) {
      try {
        if (env.ticketLogChannelId) await tickets.configureLogChannel(env.ticketLogChannelId);
        const mode = ticketStore.snapshot().config.mode;
        if (process.env.TICKETS_USE_THREADS === 'false' && mode !== 'channel') await tickets.enableChannels(ticketSeed(process.env.TICKETS_CONFIG)?.routes);
        else if (mode === 'thread' || (mode === undefined && process.env.TICKETS_USE_THREADS === 'true')) await tickets.enableThreads();
        await tickets.recover(); const messageId = await tickets.ensurePanel(); log('tickets_ready', { messageId });
      }
      catch (error) { log('tickets_setup_failed', { code: errorCode(error) }, 'error'); }
    }
  });
  client.on(Events.InteractionCreate, i => { void onInteraction(i, ctx); });
  client.on(Events.GuildMemberAdd, member => { void onMemberAdd(member, ctx); });
  client.on(Events.GuildMemberRemove, member => { void onMemberRemove(member, ctx); });
  client.on(Events.GuildMemberUpdate, (before, member) => { void onMemberScreened(before, member, ctx); });
  client.on(Events.Error, error => log('discord_client_error', { code: errorCode(error) }, 'error'));
  client.on(Events.ShardError, error => log('discord_gateway_error', { code: errorCode(error) }, 'error'));
  const timer = setInterval(() => {
    ctx.drafts.sweep(); log('health', { rssMB: Math.round(process.memoryUsage().rss / 1048576) });
    void tickets.archiveClosed().catch(error => log('ticket_archive_failed', { code: errorCode(error) }, 'warn'));
    void tickets.recover().catch(error => log('ticket_recovery_failed', { code: errorCode(error) }, 'warn'));
    void recoverJoinRoles(ctx).catch(error => log('join_role_recovery_failed', { guildId: env.guildId, code: errorCode(error) }, 'warn'));
  }, 300_000);
  timer.unref();
  let stopping = false;
  async function shutdown(code = 0) {
    if (stopping) return;
    stopping = true; clearInterval(timer);
    const deadline = setTimeout(() => process.exit(1), 20_000); deadline.unref();
    await client.destroy(); await store.idle(); await ticketStore.idle(); await allowlist?.store.idle(); await referrals?.idle();
    clearTimeout(deadline); process.exitCode = code;
    log('bot_stopped');
  }
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
  process.on('unhandledRejection', error => { log('unhandled_rejection', { code: errorCode(error) }, 'error'); void shutdown(1); });
  process.on('uncaughtException', error => { log('uncaught_exception', { code: errorCode(error) }, 'error'); void shutdown(1); });
  try { await client.login(env.token); }
  catch (error) { await shutdown(1); throw error; }
}
main().catch(error => {
  log('startup_failed', { code: errorCode(error) }, 'error');
  // Erros de configuração conhecidos têm mensagem estática, sem valores secretos.
  if (error instanceof Error && /^(DISCORD_|REGISTER_COMMANDS_|Não foi possível ler o estado)/.test(error.message)) console.error(error.message);
  process.exitCode = 1;
});
