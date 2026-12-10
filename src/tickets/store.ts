import { mkdir, open, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { snowflake, text, UserError } from '../validation/input.js';

export const departments = ['suporte', 'doacoes', 'rp', 'bug'] as const;
export type Department = typeof departments[number] | 'denuncia';
export const ticketLabels: Record<Department, { label: string; emoji: string; description: string }> = {
  suporte: { label: 'Suporte', emoji: '📩', description: 'Dúvidas e ajuda com o servidor' },
  doacoes: { label: 'Doações', emoji: '💎', description: 'Informações e atendimento sobre doações' },
  rp: { label: 'Solicitar RP', emoji: '📖', description: 'Pedidos e propostas de roleplay' },
  denuncia: { label: 'Denúncia', emoji: '🔒', description: 'Relate uma ocorrência ao CEO, à Coordenação e à Administração' },
  bug: { label: 'Reportar bug', emoji: '⚠️', description: 'Problemas técnicos e erros encontrados' },
};
export interface TicketConfig {
  mode?: 'channel' | 'thread';
  panelChannelId: string; logChannelId: string; closedCategoryId: string;
  routes: Record<Department, { categoryId: string; roleIds: string[]; logChannelId?: string; mentionRoleIds?: string[]; mentionUserIds?: string[]; parentChannelId?: string; accessRoleId?: string; notificationChannelId?: string }>;
}
export const ticketControlsVersion = 2;
export interface Ticket {
  id: string; ownerId: string; department: Department; categoryId: string; roleIds: string[];
  subject: string; description: string; createdAt: number;
  status: 'creating' | 'open' | 'closing' | 'closed'; channelId?: string; messageId?: string;
  claimedBy?: string; closedBy?: string; closedAt?: number; reason?: string; logMessageId?: string;
  creationAttempted?: boolean;
  archivePending?: boolean;
  archiveMessageId?: string;
  archiveRemovalApproved?: boolean;
  archiveFailures?: number;
  archiveNextAttempt?: number;
  kind?: 'thread'; parentChannelId?: string;
  notificationStatus?: 'pending' | 'sending' | 'sent'; notificationChannelId?: string; notificationMessageId?: string;
  participants?: { userId: string; addedBy: string; addedAt: number; pending?: boolean; removalPendingBy?: string }[];
  controlsVersion?: 1 | typeof ticketControlsVersion;
}
export interface TicketState { version: 1; config: TicketConfig; panelMessageId?: string; tickets: Ticket[] }
export function ticketDefaults(): TicketConfig {
  const route = () => ({ categoryId: '', roleIds: [] as string[] });
  return { panelChannelId: '', logChannelId: '', closedCategoryId: '', routes: { suporte: route(), doacoes: route(), rp: route(), bug: route(), denuncia: route() } };
}
export function department(value: string): Department {
  if (value !== 'denuncia' && !departments.some(d => d === value)) throw new UserError('Tipo de atendimento inválido.');
  return value as Department;
}
export function validateTicketConfig(c: TicketConfig): void {
  if (c.mode !== undefined && !['channel', 'thread'].includes(c.mode)) throw new UserError('Modo de tickets inválido.');
  for (const id of [c.panelChannelId, c.logChannelId, c.closedCategoryId]) if (id) snowflake(id);
  const report = c.routes.denuncia;
  if (report?.categoryId || report?.logChannelId || report?.roleIds.length) {
    snowflake(report.categoryId);
    snowflake(report.logChannelId ?? '');
    if (new Set(report.roleIds).size !== 3 || report.roleIds.length !== 3 || report.logChannelId === c.logChannelId || report.logChannelId === c.panelChannelId) throw new UserError('Configuração de denúncias inválida.');
  }
  for (const d of [...departments, 'denuncia'] as const) {
    const route = c.routes[d];
    if (!route || !Array.isArray(route.roleIds) || route.roleIds.length > 10) throw new UserError('Configuração de atendimento inválida.');
    if (route.categoryId) snowflake(route.categoryId);
    if (route.parentChannelId) snowflake(route.parentChannelId);
    if (route.accessRoleId) snowflake(route.accessRoleId);
    if (route.notificationChannelId) snowflake(route.notificationChannelId);
    for (const id of route.roleIds) snowflake(id);
    for (const list of [route.mentionRoleIds, route.mentionUserIds]) {
      if (list !== undefined && (!Array.isArray(list) || list.length > 10)) throw new UserError('Destinatários do atendimento inválidos.');
      for (const id of list ?? []) snowflake(id);
    }
    if (route.mentionRoleIds?.some(id => !route.roleIds.includes(id))) throw new UserError('Mencione apenas cargos da equipe do setor.');
  }
}
export function ticketSeed(value: string | undefined): TicketConfig | undefined {
  if (!value) return;
  try { const c = JSON.parse(value) as TicketConfig; c.routes.denuncia ??= ticketDefaults().routes.denuncia; validateTicketConfig(c); return c; }
  catch { throw new Error('TICKETS_CONFIG inválido; confira os IDs e os cargos.'); }
}
function validateState(s: TicketState): void {
  if (s.version !== 1 || !Array.isArray(s.tickets) || s.tickets.length > 700) throw new Error('Estado de tickets inválido.');
  validateTicketConfig(s.config);
  if (s.panelMessageId) snowflake(s.panelMessageId);
  const ids = new Set<string>();
  const ownersCreating = new Set<string>();
  for (const t of s.tickets) {
    if (!/^[a-f0-9]{20}$/.test(t.id) || ids.has(t.id)) throw new Error('ID de ticket inválido.');
    ids.add(t.id); snowflake(t.ownerId); department(t.department); snowflake(t.categoryId);
    if (!Array.isArray(t.roleIds) || t.roleIds.length > 10) throw new Error('Cargos inválidos.');
    for (const id of t.roleIds) snowflake(id);
    if (t.department === 'denuncia' && (t.kind || t.participants?.length || (t.notificationChannelId && t.notificationChannelId !== t.channelId) || new Set(t.roleIds).size !== 3 || !t.roleIds.every(id => s.config.routes.denuncia.roleIds.includes(id)))) throw new Error('Denúncia com acesso inválido.');
    if (t.archiveMessageId) snowflake(t.archiveMessageId);
    if (t.archiveRemovalApproved !== undefined && (t.archiveRemovalApproved !== true || !t.archivePending || !t.archiveMessageId)) throw new Error('Remoção de canal inválida.');
    if (t.archivePending !== undefined && (t.archivePending !== true || t.status !== 'closed' || !t.logMessageId || t.kind)) throw new Error('Arquivo de ticket inválido.');
    if (t.controlsVersion !== undefined && t.controlsVersion !== 1 && t.controlsVersion !== ticketControlsVersion) throw new Error('Controles de ticket inválidos.');
    if (t.participants !== undefined) {
      if (!Array.isArray(t.participants) || t.participants.length > 20) throw new Error('Participantes inválidos.');
      const people = new Set<string>();
      for (const p of t.participants) {
        snowflake(p.userId); snowflake(p.addedBy);
        if (p.removalPendingBy !== undefined) snowflake(p.removalPendingBy);
        if (p.userId === t.ownerId || people.has(p.userId) || !Number.isFinite(p.addedAt) || (p.pending !== undefined && typeof p.pending !== 'boolean')) throw new Error('Participante inválido.');
        people.add(p.userId);
      }
    }
    for (const id of [t.channelId, t.messageId, t.claimedBy, t.closedBy, t.logMessageId]) if (id) snowflake(id);
    if (t.kind !== undefined && t.kind !== 'thread') throw new Error('Formato de ticket inválido.');
    if (t.parentChannelId) snowflake(t.parentChannelId);
    if (t.kind === 'thread' && !t.parentChannelId) throw new Error('Central do tópico ausente.');
    if (t.notificationStatus !== undefined && !['pending', 'sending', 'sent'].includes(t.notificationStatus)) throw new Error('Notificação inválida.');
    for (const id of [t.notificationChannelId, t.notificationMessageId]) if (id) snowflake(id);
    if (t.notificationStatus && !t.notificationChannelId) throw new Error('Destino do aviso ausente.');
    text(t.subject, 100); text(t.description, 1800);
    if (!Number.isFinite(t.createdAt) || !['creating', 'open', 'closing', 'closed'].includes(t.status)) throw new Error('Ticket inválido.');
    if (t.status !== 'creating' && !t.channelId) throw new Error('Canal do ticket ausente.');
    if (t.status === 'creating') {
      if (ownersCreating.has(`${t.ownerId}:${t.department}`)) throw new Error('Abertura de ticket duplicada.');
      ownersCreating.add(`${t.ownerId}:${t.department}`);
    }
    if (t.reason !== undefined) text(t.reason, 500, 'Motivo', 0);
  }
}
export class TicketStore {
  private state!: TicketState;
  private queue: Promise<unknown> = Promise.resolve();
  readonly path: string;
  constructor(readonly dir: string) { this.path = join(dir, 'tickets.json'); }
  async init(seed?: TicketConfig): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    try {
      if ((await stat(this.path)).size > 4_000_000) throw new Error('Arquivo de tickets muito grande.');
      this.state = JSON.parse(await readFile(this.path, 'utf8')) as TicketState;
      // Versões anteriores possuíam apenas os quatro setores comuns.
      this.state.config.routes.denuncia ??= ticketDefaults().routes.denuncia;
      if (seed?.routes.denuncia.categoryId) this.state.config.routes.denuncia = seed.routes.denuncia;
      validateState(this.state);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Não foi possível ler os tickets. O arquivo não foi sobrescrito.');
      this.state = { version: 1, config: seed ?? ticketDefaults(), tickets: [] };
      validateState(this.state); await this.save(this.state);
    }
  }
  snapshot(): TicketState { return structuredClone(this.state); }
  async transact<T>(fn: (s: TicketState) => T): Promise<T> {
    const op = this.queue.then(async () => {
      const next = this.snapshot(); const result = fn(next);
      // O histórico completo continua no Discord. Limitamos apenas o índice local de encerrados.
      const closed = next.tickets.filter(t => t.status === 'closed' && !t.archivePending).slice(-500);
      next.tickets = [...closed, ...next.tickets.filter(t => t.status !== 'closed' || t.archivePending)];
      validateState(next); await this.save(next); this.state = next; return result;
    });
    this.queue = op.catch(() => undefined); return op;
  }
  async idle(): Promise<void> { await this.queue; }
  private async save(s: TicketState): Promise<void> {
    const file = await open(`${this.path}.tmp`, 'w', 0o600);
    try { await file.writeFile(JSON.stringify(s)); await file.sync(); } finally { await file.close(); }
    await rename(`${this.path}.tmp`, this.path);
  }
}
