import { randomUUID, createHash } from 'node:crypto';
import { MessageFlags, TextDisplayBuilder, type APIEmbed, type MessageCreateOptions } from 'discord.js';
import { UserError, validateEmbeds, validateUrlButtons, type UrlButton } from '../validation/input.js';
import { linkRows } from '../components/link-buttons.js';
import { publicationCard } from '../components/publication-card.js';
import type { Post } from '../templates/embeds.js';
import type { Store } from './store.js';
import type { PublicationVideo } from './publication-video.js';
import { youtubeUrl } from '../validation/youtube.js';
export const maxPublicationMentions = 25;
export interface Draft { id: string; ownerId: string; guildId: string; channelId: string; expiresAt: number; post?: Post; embeds: APIEmbed[]; links: UrlButton[]; video?: PublicationVideo; youtube?: string; layoutV2: boolean; busy: boolean; notifyEveryone: boolean; notifyUserIds: string[] }
export class Drafts {
  private items = new Map<string, Draft>();
  constructor(private now = () => Date.now()) {}
  create(input: Omit<Draft, 'id' | 'expiresAt' | 'busy' | 'notifyEveryone' | 'notifyUserIds' | 'links' | 'layoutV2'> & { links?: UrlButton[] }): Draft {
    this.sweep();
    if (this.items.size >= 100 || [...this.items.values()].filter(d => d.ownerId === input.ownerId).length >= 5) throw new UserError('Limite de rascunhos. Cancele uma prévia ou aguarde 15 minutos.');
    const draft: Draft = { ...input, links: validateUrlButtons(input.links ?? []), layoutV2: input.post?.imagePosition === 'top' || !!input.post?.closingText?.trim() || !!input.video || !!input.youtube, id: randomUUID(), expiresAt: this.now() + 15 * 60_000, busy: false, notifyEveryone: false, notifyUserIds: [] };
    this.items.set(draft.id, draft); return draft;
  }
  get(id: string, ownerId: string, guildId: string): Draft {
    const draft = this.items.get(id);
    if (!draft || draft.expiresAt <= this.now()) { this.items.delete(id); throw new UserError('Prévia expirada. Crie uma nova publicação.'); }
    if (draft.ownerId !== ownerId || draft.guildId !== guildId) throw new UserError('Esta prévia pertence a outro administrador.');
    if (draft.busy) throw new UserError('Esta publicação já está sendo processada.');
    return draft;
  }
  remove(id: string): void { this.items.delete(id); }
  sweep(): void { for (const [id, draft] of this.items) if (draft.expiresAt <= this.now() && !draft.busy) this.items.delete(id); }
}
export function fingerprint(d: Draft): string {
  const embeds = d.embeds.map(({ timestamp: _timestamp, ...e }) => e);
  // Alterar a notificação não permite republicar o mesmo conteúdo dentro da janela de deduplicação.
  const links = validateUrlButtons(d.links);
  const parts: unknown[] = links.length ? [d.guildId, d.channelId, embeds, links] : [d.guildId, d.channelId, embeds];
  if (d.layoutV2) parts.push({ layout: 'card', imagePosition: d.post?.imagePosition ?? 'bottom', ...(d.post?.closingText ? { closingText: d.post.closingText } : {}) });
  if (d.video) parts.push({ video: d.video.id });
  if (d.youtube) parts.push({ youtube: youtubeUrl(d.youtube) });
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function mentionText(draft: Draft): string {
  return [...(draft.notifyEveryone ? ['@everyone'] : []), ...draft.notifyUserIds.map(id => `<@${id}>`)].join(' ');
}
export function publicationAuditAction(draft: Draft): string {
  if (draft.notifyEveryone) return 'publication_sent_everyone';
  return draft.notifyUserIds.length ? 'publication_sent_users' : 'publication_sent';
}
export function publicationOptions(draft: Draft, nonce: string, video?: Buffer): MessageCreateOptions {
  if (draft.video && !video) throw new UserError('O vídeo precisa estar disponível antes de publicar.');
  const filename = draft.video ? `ascendio-video.${draft.video.format}` : undefined;
  const mentions = mentionText(draft);
  const allowedMentions: NonNullable<MessageCreateOptions['allowedMentions']> = {
    parse: draft.notifyEveryone ? ['everyone'] : [], users: draft.notifyUserIds, roles: [], repliedUser: false,
  };
  if (draft.layoutV2) return {
    flags: MessageFlags.IsComponentsV2,
    components: [...(mentions ? [new TextDisplayBuilder().setContent(mentions)] : []), publicationCard(draft.embeds, draft.post?.imagePosition ?? 'bottom', mentions, draft.post?.closingText, filename ? `attachment://${filename}` : undefined, draft.youtube), ...linkRows(draft.links)],
    ...(video && filename ? { files: [{ attachment: video, name: filename }] } : {}),
    nonce, enforceNonce: true,
    allowedMentions,
  };
  return {
    embeds: draft.embeds, components: linkRows(draft.links), nonce, enforceNonce: true,
    ...(mentions ? { content: mentions } : {}),
    allowedMentions,
  };
}
export async function publish(draft: Draft, store: Store, send: (embeds: APIEmbed[], nonce: string) => Promise<{ id: string }>): Promise<string> {
  if (draft.busy) throw new UserError('Publicação em processamento.');
  validateEmbeds(draft.embeds);
  validateUrlButtons(draft.links);
  if (draft.layoutV2) publicationCard(draft.embeds, draft.post?.imagePosition ?? 'bottom', mentionText(draft), draft.post?.closingText, undefined, draft.youtube);
  draft.busy = true;
  const key = fingerprint(draft);
  let reserved = false;
  try {
    await store.transact(state => {
      if (state.receipts.some(r => r.draftId === draft.id || (r.key === key && (r.status === 'sending' || Date.now() - r.at < 600_000)))) throw new UserError('Publicação duplicada ou com envio pendente. Confira o canal e o registro antes de tentar novamente.');
      state.receipts.push({ key, draftId: draft.id, at: Date.now(), status: 'sending' });
      state.audit.push({ time: Date.now(), action: 'publication_reserved', userId: draft.ownerId, channelId: draft.channelId });
    });
    reserved = true;
    // Nonce com no máximo 25 caracteres e reserva persistida antes da chamada externa.
    const message = await send(draft.embeds, createHash('sha256').update(draft.id).digest('hex').slice(0, 24));
    await store.transact(state => {
      const receipt = state.receipts.find(r => r.draftId === draft.id)!;
      receipt.status = 'sent'; receipt.messageId = message.id;
      state.audit.push({ time: Date.now(), action: publicationAuditAction(draft), userId: draft.ownerId, channelId: draft.channelId, messageId: message.id });
    });
    return message.id;
  } catch (error) {
    if (reserved) throw new UserError('O resultado do envio precisa ser conferido no canal. A reserva foi mantida para evitar duplicidade; consulte /configurar historico.');
    throw error;
  } finally { draft.busy = false; }
}
