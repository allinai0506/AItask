import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  MailboxConfig,
  MailboxProtocol,
  MailboxProviderPreset,
  MailboxProviderPresetId,
  MailboxScope,
  MailboxSyncResult,
  MailboxTestResult,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { readConfiguredSecret } from '../security/runtimeConfig';
import { FieldCollectionSkill } from '../skills/fieldCollectionSkill';
import { evaluateOutboundHostPolicy } from './urlPolicy';

export const MAILBOX_PROVIDER_PRESETS: ReadonlyArray<MailboxProviderPreset> = [
  {
    id: 'exmail',
    name: '腾讯企业邮箱',
    category: 'enterprise',
    imapHost: 'imap.exmail.qq.com',
    imapPort: 993,
    pop3Host: 'pop.exmail.qq.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '请在腾讯企业邮「设置 → 客户端设置」开启 IMAP/POP 服务，并生成客户端专用密码填入授权码。',
  },
  {
    id: 'aliyun_enterprise',
    name: '阿里企业邮箱',
    category: 'enterprise',
    imapHost: 'imap.qiye.aliyun.com',
    imapPort: 993,
    pop3Host: 'pop.qiye.aliyun.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '若启用三方客户端安全密码，请填入专用授权码而非网页登录密码。',
  },
  {
    id: 'netease_enterprise',
    name: '网易企业邮箱',
    category: 'enterprise',
    imapHost: 'imaphz.qiye.163.com',
    imapPort: 993,
    pop3Host: 'pophz.qiye.163.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '请在网易企业邮「设置 → 客户端授权密码」开启 IMAP/POP3 并生成专用授权码。',
  },
  {
    id: 'qq',
    name: 'QQ 邮箱',
    category: 'personal',
    imapHost: 'imap.qq.com',
    imapPort: 993,
    pop3Host: 'pop.qq.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '请在 QQ 邮箱「设置 → 账号」开启 IMAP/SMTP 或 POP3/SMTP 服务，并填入 16 位授权码。',
  },
  {
    id: '163',
    name: '网易 163 邮箱',
    category: 'personal',
    imapHost: 'imap.163.com',
    imapPort: 993,
    pop3Host: 'pop.163.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '请在 163 邮箱「设置 → POP3/SMTP/IMAP」开启对应服务并填入客户端授权密码。',
  },
  {
    id: '126',
    name: '网易 126 邮箱',
    category: 'personal',
    imapHost: 'imap.126.com',
    imapPort: 993,
    pop3Host: 'pop.126.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '请在 126 邮箱「设置 → POP3/SMTP/IMAP」开启对应服务并填入客户端授权密码。',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'personal',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    pop3Host: 'pop.gmail.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '需开启两步验证并生成「应用专用密码」；部分企业 Google Workspace 策略已限制基础密码直连。',
  },
  {
    id: 'outlook',
    name: 'Outlook / Microsoft 365',
    category: 'enterprise',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    pop3Host: 'outlook.office365.com',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '仅兼容已允许基础密码/应用密码的租户；现代 Microsoft 365 默认强制 OAuth2，直连可能被拒。',
  },
  {
    id: 'custom',
    name: '自建 / 其他企业邮箱',
    category: 'custom',
    imapHost: '',
    imapPort: 993,
    pop3Host: '',
    pop3Port: 995,
    useTls: true,
    defaultFolder: 'INBOX',
    authTip: '支持 Exchange / Coremail 等标准 POP3S (995) 与 IMAPS (993) 服务；内网地址需在服务端白名单放行。',
  },
];

const VALID_PRESETS = new Set<MailboxProviderPresetId>(MAILBOX_PROVIDER_PRESETS.map((p) => p.id));
const BLOCKED_INFRA_PORTS = new Set([22, 23, 25, 465, 587, 2375, 2376, 2379, 3306, 5432, 6379, 9200, 11211, 27017]);
const MAX_RAW_MESSAGE_BYTES = 5 * 1024 * 1024;
const MAX_CONTENT_CHARS = 12000;
const SOCKET_TIMEOUT_MS = 15000;
const POLL_CHECK_INTERVAL_MS = 60000;

const ephemeralMailboxKey = crypto.randomBytes(32);

export function resolveMailboxSecretKey(): { key: Buffer; mode: 'env_key' | 'ephemeral_key' } {
  const configured =
    readConfiguredSecret('MAILBOX_SECRET_KEY') ||
    readConfiguredSecret('WEAVER_AUTH_STATE_KEY') ||
    readConfiguredSecret('SESSION_SECRET');
  if (configured) {
    return {
      key: crypto.createHash('sha256').update(`haflow-mailbox-secret:${configured}`, 'utf8').digest(),
      mode: 'env_key',
    };
  }
  return { key: ephemeralMailboxKey, mode: 'ephemeral_key' };
}

export function encryptMailboxSecret(plain: string): string {
  if (!plain) return '';
  const { key } = resolveMailboxSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptMailboxSecret(encoded: string): string {
  if (!encoded || !encoded.startsWith('v1:')) return '';
  try {
    const parts = encoded.split(':');
    if (parts.length !== 4) return '';
    const { key } = resolveMailboxSecretKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ct = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function redactSecret(text: string, secret?: string): string {
  let out = String(text || '');
  if (secret && secret.length >= 2) {
    out = out.split(secret).join('***');
  }
  return out.replace(/PASS\s+\S+/gi, 'PASS ***').slice(0, 400);
}

function hasControlChars(val: string): boolean {
  return /[\r\n\0]/.test(val);
}

function validateMailPort(port: number): string | null {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return '端口必须为 1–65535 之间的整数';
  }
  if (BLOCKED_INFRA_PORTS.has(port)) {
    return `端口 ${port} 属于受限基础设施或发信端口，请填写 POP3 (995/110) 或 IMAP (993/143) 收信端口`;
  }
  return null;
}

function stripHtmlFallback(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface ParsedEmailMessage {
  uid: string;
  messageId: string;
  subject: string;
  from: string;
  to: string;
  dateIso: string;
  bodyText: string;
  attachmentNames: string[];
}

export interface MailboxRow {
  id: string;
  label: string;
  scope: MailboxScope;
  owner_user_id: string;
  department_id: string | null;
  email_address: string;
  provider_preset: MailboxProviderPresetId;
  protocol: MailboxProtocol;
  host: string;
  port: number;
  use_tls: number;
  username: string;
  auth_secret_enc: string;
  folder: string;
  poll_interval_minutes: number;
  max_fetch_per_sync: number;
  enabled: number;
  last_sync_at: string | null;
  last_sync_status: 'ok' | 'error' | null;
  last_sync_error: string | null;
  last_sync_count: number;
  last_imap_uid: number;
  created_at: string;
  updated_at: string;
}

export interface MailboxUpsertInput {
  label?: string;
  scope?: MailboxScope;
  departmentId?: string | null;
  emailAddress?: string;
  providerPreset?: MailboxProviderPresetId;
  protocol?: MailboxProtocol;
  host?: string;
  port?: number;
  useTls?: boolean;
  username?: string;
  authSecret?: string;
  folder?: string;
  pollIntervalMinutes?: number;
  maxFetchPerSync?: number;
  enabled?: boolean;
}

export interface MailboxConnectionTarget {
  protocol: MailboxProtocol;
  host: string;
  port: number;
  useTls: boolean;
  username: string;
  secret: string;
  folder: string;
  maxFetch: number;
  lastImapUid?: number;
  seenUids?: Set<string>;
}

export interface MailboxTransportAdapter {
  testConnection(target: MailboxConnectionTarget): Promise<{ messageCount: number; message: string }>;
  fetchMessages(target: MailboxConnectionTarget): Promise<{ messages: ParsedEmailMessage[]; highestImapUid?: number }>;
}

/**
 * Zero-dependency, strictly READ-ONLY POP3 client (supports implicit TLS / POP3S and STLS upgrade).
 * Allowed commands ONLY: USER, PASS, STAT, UIDL, RETR, STLS, QUIT. Never sends DELE/RSET.
 */
class Pop3LineClient {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = Buffer.alloc(0);
  private pendingResolve: ((data: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private pendingMultiline = false;
  private closed = false;
  private lastError: Error | null = null;

  private constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.bindSocket(socket);
  }

  private bindSocket(socket: net.Socket | tls.TLSSocket) {
    socket.setTimeout(SOCKET_TIMEOUT_MS);
    socket.on('data', (chunk: Buffer) => {
      if (this.buffer.length + chunk.length > MAX_RAW_MESSAGE_BYTES + 65536) {
        this.failPending(new Error('邮件响应超出 5MB 安全上限，已中止下载'));
        this.close();
        return;
      }
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drainBuffer();
    });
    socket.on('timeout', () => {
      this.failPending(new Error('POP3 服务器响应超时（15 秒）'));
      this.close();
    });
    socket.on('error', (err) => {
      this.lastError = err;
      this.failPending(err);
    });
    socket.on('close', () => {
      this.closed = true;
      this.failPending(this.lastError || new Error('POP3 连接已提前断开'));
    });
  }

  private failPending(err: Error) {
    if (this.pendingReject) {
      const rej = this.pendingReject;
      this.pendingResolve = null;
      this.pendingReject = null;
      rej(err);
    }
  }

  private drainBuffer() {
    if (!this.pendingResolve) return;
    if (!this.pendingMultiline) {
      const idx = this.buffer.indexOf('\r\n');
      if (idx === -1) return;
      const line = this.buffer.subarray(0, idx).toString('utf8');
      this.buffer = this.buffer.subarray(idx + 2);
      const res = this.pendingResolve;
      this.pendingResolve = null;
      this.pendingReject = null;
      res(line);
      return;
    }

    // For multiline commands: if the first line starts with -ERR, resolve immediately as single-line error
    const firstNl = this.buffer.indexOf('\r\n');
    if (firstNl === -1) return;
    const firstLine = this.buffer.subarray(0, firstNl).toString('utf8');
    if (firstLine.startsWith('-ERR')) {
      this.buffer = this.buffer.subarray(firstNl + 2);
      const res = this.pendingResolve;
      this.pendingResolve = null;
      this.pendingReject = null;
      res(firstLine);
      return;
    }

    // Look for terminating "\r\n.\r\n" after first line
    const termIdx = this.buffer.indexOf('\r\n.\r\n', firstNl);
    if (termIdx === -1) return;
    const payload = this.buffer.subarray(0, termIdx).toString('latin1');
    this.buffer = this.buffer.subarray(termIdx + 5);
    const res = this.pendingResolve;
    this.pendingResolve = null;
    this.pendingReject = null;
    res(payload);
  }

  private waitResponse(multiline: boolean): Promise<string> {
    if (this.closed) return Promise.reject(this.lastError || new Error('POP3 连接已关闭'));
    return new Promise((resolve, reject) => {
      this.pendingMultiline = multiline;
      this.pendingResolve = resolve;
      this.pendingReject = reject;
      this.drainBuffer();
    });
  }

  public static async connect(host: string, port: number, useTls: boolean, rejectUnauthorized: boolean): Promise<Pop3LineClient> {
    const socket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      if (useTls) {
        const s = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized, timeout: SOCKET_TIMEOUT_MS }, () => {
          s.removeListener('error', onError);
          resolve(s);
        });
        s.once('error', onError);
      } else {
        const s = net.connect({ host, port, timeout: SOCKET_TIMEOUT_MS }, () => {
          s.removeListener('error', onError);
          resolve(s);
        });
        s.once('error', onError);
      }
    });
    const client = new Pop3LineClient(socket);
    const greeting = await client.waitResponse(false);
    if (!greeting.startsWith('+OK')) {
      client.close();
      throw new Error(`POP3 欢迎响应异常: ${greeting}`);
    }
    return client;
  }

  public async upgradeStartTls(host: string, rejectUnauthorized: boolean): Promise<void> {
    const res = await this.sendCommand('STLS', false);
    if (!res.startsWith('+OK')) {
      throw new Error(`服务器不支持 STLS 加密升级: ${res}`);
    }
    const raw = this.socket;
    raw.removeAllListeners('data');
    raw.removeAllListeners('timeout');
    raw.removeAllListeners('error');
    raw.removeAllListeners('close');
    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const s = tls.connect({ socket: raw, servername: net.isIP(host) ? undefined : host, rejectUnauthorized, timeout: SOCKET_TIMEOUT_MS }, () => resolve(s));
      s.once('error', reject);
    });
    this.socket = tlsSocket;
    this.buffer = Buffer.alloc(0);
    this.bindSocket(tlsSocket);
  }

  public async sendCommand(command: string, multiline = false): Promise<string> {
    if (this.closed) throw this.lastError || new Error('POP3 连接已关闭');
    const safeCmd = command.replace(/[\r\n\0]/g, '');
    // Strictly allow only read-only POP3 commands (defense-in-depth)
    const verb = safeCmd.split(' ')[0]?.toUpperCase() || '';
    if (!new Set(['USER', 'PASS', 'STAT', 'UIDL', 'RETR', 'STLS', 'QUIT']).has(verb)) {
      throw new Error(`POP3 安全拦截：禁止执行非只读命令 ${verb}`);
    }
    const promise = this.waitResponse(multiline);
    this.socket.write(`${safeCmd}\r\n`);
    return promise;
  }

  public async quit(): Promise<void> {
    if (this.closed) return;
    try {
      await this.sendCommand('QUIT', false);
    } catch {
      // ignore disconnect errors on QUIT
    } finally {
      this.close();
    }
  }

  public close(): void {
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
  }
}

function unstuffPop3Body(payloadLatin1: string): Buffer {
  const firstNl = payloadLatin1.indexOf('\r\n');
  const body = firstNl >= 0 ? payloadLatin1.slice(firstNl + 2) : '';
  return Buffer.from(body.replace(/\r\n\.\./g, '\r\n.'), 'latin1');
}

async function parseRawEmailBuffer(uid: string, rawBuffer: Buffer): Promise<ParsedEmailMessage> {
  const parsed = await simpleParser(rawBuffer);
  const subject = (parsed.subject || '（无主题邮件）').trim().slice(0, 200);
  const from = (parsed.from?.text || '未知发件人').trim().slice(0, 180);
  const toVal = Array.isArray(parsed.to) ? parsed.to.map((t) => t.text).join(', ') : parsed.to?.text || '';
  const to = toVal.trim().slice(0, 180);
  const messageId = String(parsed.messageId || '').trim().slice(0, 240);
  const dateIso = parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : new Date().toISOString();
  const plainText = (parsed.text || '').trim();
  const htmlText = typeof parsed.html === 'string' ? stripHtmlFallback(parsed.html) : '';
  const bodyText = (plainText || htmlText || '（邮件无正文内容）').slice(0, MAX_CONTENT_CHARS);
  const attachmentNames = (parsed.attachments || [])
    .map((a) => String(a.filename || '未命名附件').trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 12);
  return { uid, messageId, subject, from, to, dateIso, bodyText, attachmentNames };
}

export class RealMailboxTransport implements MailboxTransportAdapter {
  private readonly rejectUnauthorized: boolean;

  constructor(options?: { rejectUnauthorized?: boolean }) {
    this.rejectUnauthorized = options?.rejectUnauthorized ?? true;
  }

  public async testConnection(target: MailboxConnectionTarget): Promise<{ messageCount: number; message: string }> {
    if (target.protocol === 'pop3') {
      const client = await Pop3LineClient.connect(target.host, target.port, target.useTls, this.rejectUnauthorized);
      try {
        if (!target.useTls) {
          await client.upgradeStartTls(target.host, this.rejectUnauthorized);
        }
        const userRes = await client.sendCommand(`USER ${target.username}`);
        if (!userRes.startsWith('+OK')) throw new Error(`账号验证失败: ${userRes}`);
        const passRes = await client.sendCommand(`PASS ${target.secret}`);
        if (!passRes.startsWith('+OK')) throw new Error(`授权码/密码验证失败: ${redactSecret(passRes, target.secret)}`);
        const statRes = await client.sendCommand('STAT');
        if (!statRes.startsWith('+OK')) throw new Error(`读取邮件数量失败: ${statRes}`);
        const count = Number(statRes.split(/\s+/)[1] || 0);
        return { messageCount: Number.isFinite(count) ? count : 0, message: `POP3 连接成功（只读模式），当前邮箱共有 ${count} 封邮件` };
      } finally {
        await client.quit();
      }
    }

    const client = new ImapFlow({
      host: target.host,
      port: target.port,
      secure: target.useTls,
      auth: { user: target.username, pass: target.secret },
      tls: { rejectUnauthorized: this.rejectUnauthorized, minVersion: 'TLSv1.2' },
      logger: false,
      socketTimeout: SOCKET_TIMEOUT_MS,
      greetingTimeout: SOCKET_TIMEOUT_MS,
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock(target.folder || 'INBOX', { readOnly: true });
      try {
        const exists = client.mailbox && typeof client.mailbox === 'object' ? Number(client.mailbox.exists || 0) : 0;
        return { messageCount: exists, message: `IMAP 连接成功（只读模式），「${target.folder || 'INBOX'}」共有 ${exists} 封邮件` };
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  public async fetchMessages(target: MailboxConnectionTarget): Promise<{ messages: ParsedEmailMessage[]; highestImapUid?: number }> {
    const maxFetch = Math.max(1, Math.min(50, target.maxFetch || 20));
    const seen = target.seenUids || new Set<string>();

    if (target.protocol === 'pop3') {
      const client = await Pop3LineClient.connect(target.host, target.port, target.useTls, this.rejectUnauthorized);
      try {
        if (!target.useTls) {
          await client.upgradeStartTls(target.host, this.rejectUnauthorized);
        }
        const userRes = await client.sendCommand(`USER ${target.username}`);
        if (!userRes.startsWith('+OK')) throw new Error(`账号验证失败: ${userRes}`);
        const passRes = await client.sendCommand(`PASS ${target.secret}`);
        if (!passRes.startsWith('+OK')) throw new Error(`授权码/密码验证失败: ${redactSecret(passRes, target.secret)}`);

        const uidlRes = await client.sendCommand('UIDL', true);
        if (!uidlRes.startsWith('+OK')) throw new Error(`获取 POP3 UIDL 列表失败: ${uidlRes}`);

        const lines = uidlRes.split('\r\n').slice(1);
        const entries: Array<{ num: number; uid: string }> = [];
        for (const line of lines) {
          const m = line.trim().match(/^(\d+)\s+(.+)$/);
          if (m) {
            entries.push({ num: Number(m[1]), uid: `pop3:${m[2].trim().slice(0, 180)}` });
          }
        }
        // Take the newest unseen entries (POP3 numbers increase with arrival)
        const unseen = entries.filter((e) => !seen.has(e.uid));
        const toFetch = unseen.slice(-maxFetch);
        const messages: ParsedEmailMessage[] = [];
        for (const entry of toFetch) {
          const retr = await client.sendCommand(`RETR ${entry.num}`, true);
          if (!retr.startsWith('+OK')) continue;
          const rawBuf = unstuffPop3Body(retr);
          messages.push(await parseRawEmailBuffer(entry.uid, rawBuf));
        }
        return { messages };
      } finally {
        await client.quit();
      }
    }

    const client = new ImapFlow({
      host: target.host,
      port: target.port,
      secure: target.useTls,
      auth: { user: target.username, pass: target.secret },
      tls: { rejectUnauthorized: this.rejectUnauthorized, minVersion: 'TLSv1.2' },
      logger: false,
      socketTimeout: SOCKET_TIMEOUT_MS,
      greetingTimeout: SOCKET_TIMEOUT_MS,
    });

    try {
      await client.connect();
      const lock = await client.getMailboxLock(target.folder || 'INBOX', { readOnly: true });
      try {
        const mailboxInfo = client.mailbox && typeof client.mailbox === 'object' ? client.mailbox : null;
        const total = mailboxInfo ? Number(mailboxInfo.exists || 0) : 0;
        if (total === 0) {
          return { messages: [], highestImapUid: target.lastImapUid || 0 };
        }

        let candidateUids: number[] = [];
        if (target.lastImapUid && target.lastImapUid > 0) {
          const found = await client.search({ uid: `${target.lastImapUid + 1}:*` }, { uid: true });
          if (Array.isArray(found)) {
            candidateUids = found.filter((u) => u > (target.lastImapUid || 0)).sort((a, b) => a - b);
          }
        } else {
          // Initial sync: fetch only the newest `maxFetch` messages by sequence range
          const startSeq = Math.max(1, total - maxFetch + 1);
          const found = await client.search({ seq: `${startSeq}:${total}` }, { uid: true });
          if (Array.isArray(found)) {
            candidateUids = found.sort((a, b) => a - b);
          }
        }

        const unseenUids = candidateUids.filter((u) => !seen.has(`imap:${u}`));
        const toFetchUids = unseenUids.slice(-maxFetch);
        const messages: ParsedEmailMessage[] = [];
        let highestUid = target.lastImapUid || 0;

        for (const uid of toFetchUids) {
          if (uid > highestUid) highestUid = uid;
          const msg = await client.fetchOne(String(uid), { source: true, uid: true }, { uid: true });
          if (msg && msg.source) {
            const buf = Buffer.isBuffer(msg.source) ? msg.source : Buffer.from(msg.source);
            if (buf.length <= MAX_RAW_MESSAGE_BYTES) {
              messages.push(await parseRawEmailBuffer(`imap:${uid}`, buf));
            }
          }
        }
        return { messages, highestImapUid: highestUid };
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
  }
}

export class MailboxService {
  private readonly db: HAFlowDatabase;
  private readonly security: SecurityService;
  private readonly fieldCollection: FieldCollectionSkill;
  private readonly transport: MailboxTransportAdapter;
  private readonly allowLocalhostForTests: boolean;
  private readonly inFlightSyncs = new Set<string>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    db: HAFlowDatabase,
    security: SecurityService,
    fieldCollection: FieldCollectionSkill,
    options?: {
      transport?: MailboxTransportAdapter;
      allowLocalhostForTests?: boolean;
      enableAutoPolling?: boolean;
    }
  ) {
    this.db = db;
    this.security = security;
    this.fieldCollection = fieldCollection;
    this.transport = options?.transport || new RealMailboxTransport();
    this.allowLocalhostForTests = Boolean(options?.allowLocalhostForTests);
    if (options?.enableAutoPolling) {
      this.startPolling();
    }
  }

  public startPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.runDuePolls();
    }, POLL_CHECK_INTERVAL_MS);
    if (typeof this.pollTimer.unref === 'function') {
      this.pollTimer.unref();
    }
  }

  public stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public getPresets(): ReadonlyArray<MailboxProviderPreset> {
    return MAILBOX_PROVIDER_PRESETS;
  }

  private getRowById(id: string): MailboxRow | null {
    const r = this.db.db.prepare('SELECT * FROM mailboxes WHERE id = ? LIMIT 1').get(id) as unknown as MailboxRow | undefined;
    return r || null;
  }

  private countSeen(mailboxId: string): number {
    const r = this.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM mailbox_seen_messages WHERE mailbox_id = ?')
      .get(mailboxId) as { cnt: number } | undefined;
    return Number(r?.cnt || 0);
  }

  public canManageCompanyMailboxes(ctx: AuthContext): boolean {
    return (
      ctx.permissions.includes('org:manage') ||
      ctx.permissions.includes('connector:manage') ||
      ctx.role.code === 'EXECUTIVE' ||
      ctx.role.code === 'INTEGRATION_ADMIN'
    );
  }

  public canViewMailbox(ctx: AuthContext, row: MailboxRow): boolean {
    if (row.scope === 'personal') {
      return row.owner_user_id === ctx.user.id;
    }
    if (this.canManageCompanyMailboxes(ctx)) return true;
    const access = this.security.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return true;
    if (!row.department_id) {
      return this.security.hasPermission(ctx, 'signal:read') || this.security.hasPermission(ctx, 'signal:write');
    }
    return access.readDeptIds.has(row.department_id);
  }

  public canManageMailbox(ctx: AuthContext, row: MailboxRow): boolean {
    if (row.scope === 'personal') return row.owner_user_id === ctx.user.id;
    return this.canManageCompanyMailboxes(ctx);
  }

  private toPublicConfig(row: MailboxRow, ctx: AuthContext): MailboxConfig {
    const users = this.db.getUsers();
    const departments = this.db.getDepartments();
    const owner = users.find((u) => u.id === row.owner_user_id);
    const dept = row.department_id ? departments.find((d) => d.id === row.department_id) : undefined;
    return {
      id: row.id,
      label: row.label,
      scope: row.scope,
      ownerUserId: row.owner_user_id,
      ownerUserName: owner?.name,
      departmentId: row.department_id,
      departmentName: dept?.name || null,
      emailAddress: row.email_address,
      providerPreset: row.provider_preset,
      protocol: row.protocol,
      host: row.host,
      port: Number(row.port),
      useTls: Boolean(row.use_tls),
      username: row.username,
      hasSecret: Boolean(row.auth_secret_enc),
      secretStorageMode: resolveMailboxSecretKey().mode,
      folder: row.folder || 'INBOX',
      pollIntervalMinutes: Number(row.poll_interval_minutes || 0),
      maxFetchPerSync: Number(row.max_fetch_per_sync || 20),
      enabled: Boolean(row.enabled),
      lastSyncAt: row.last_sync_at || null,
      lastSyncStatus: row.last_sync_status || null,
      lastSyncError: row.last_sync_error || null,
      lastSyncCount: Number(row.last_sync_count || 0),
      lastImapUid: Number(row.last_imap_uid || 0),
      totalSeenCount: this.countSeen(row.id),
      canManage: this.canManageMailbox(ctx, row),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public listMailboxes(ctx: AuthContext): MailboxConfig[] {
    const rows = this.db.db
      .prepare('SELECT * FROM mailboxes ORDER BY scope ASC, updated_at DESC')
      .all() as unknown as MailboxRow[];
    return rows.filter((r) => this.canViewMailbox(ctx, r)).map((r) => this.toPublicConfig(r, ctx));
  }

  private validateHostAndPort(host: string, port: number): string | null {
    const portErr = validateMailPort(port);
    if (portErr) return portErr;
    if (!this.allowLocalhostForTests) {
      const policy = evaluateOutboundHostPolicy(host);
      if (!policy.allowed) return policy.reason;
    }
    return null;
  }

  private normalizeInput(input: MailboxUpsertInput, existing?: MailboxRow): {
    ok: true;
    data: {
      label: string;
      scope: MailboxScope;
      departmentId: string | null;
      emailAddress: string;
      providerPreset: MailboxProviderPresetId;
      protocol: MailboxProtocol;
      host: string;
      port: number;
      useTls: boolean;
      username: string;
      folder: string;
      pollIntervalMinutes: number;
      maxFetchPerSync: number;
      enabled: boolean;
      newSecret?: string;
    };
  } | { ok: false; error: string } {
    const scope: MailboxScope = input.scope ?? existing?.scope ?? 'personal';
    if (scope !== 'personal' && scope !== 'company') {
      return { ok: false, error: '邮箱归属类型必须是 personal 或 company' };
    }
    const protocol: MailboxProtocol = input.protocol ?? existing?.protocol ?? 'imap';
    if (protocol !== 'imap' && protocol !== 'pop3') {
      return { ok: false, error: '协议仅支持 imap 或 pop3' };
    }
    const providerPreset: MailboxProviderPresetId =
      input.providerPreset && VALID_PRESETS.has(input.providerPreset)
        ? input.providerPreset
        : existing?.provider_preset ?? 'custom';
    const emailAddress = String(input.emailAddress ?? existing?.email_address ?? '').trim().toLowerCase();
    if (!emailAddress || !emailAddress.includes('@') || hasControlChars(emailAddress)) {
      return { ok: false, error: '请输入有效的邮箱地址' };
    }
    const host = String(input.host ?? existing?.host ?? '').trim().toLowerCase();
    const useTls = input.useTls !== undefined ? Boolean(input.useTls) : existing ? Boolean(existing.use_tls) : true;
    const defaultPort = protocol === 'imap' ? (useTls ? 993 : 143) : useTls ? 995 : 110;
    const port = input.port !== undefined ? Number(input.port) : existing ? Number(existing.port) : defaultPort;
    const hostErr = this.validateHostAndPort(host, port);
    if (hostErr) return { ok: false, error: hostErr };

    const username = String(input.username ?? existing?.username ?? emailAddress).trim();
    if (!username || hasControlChars(username)) {
      return { ok: false, error: '邮箱账号非法或包含不支持的字符' };
    }
    const folder = String(input.folder ?? existing?.folder ?? 'INBOX').trim() || 'INBOX';
    if (hasControlChars(folder) || folder.length > 100) {
      return { ok: false, error: '邮箱文件夹名称非法' };
    }
    const newSecret = typeof input.authSecret === 'string' && input.authSecret.trim() ? input.authSecret.trim() : undefined;
    if (newSecret && hasControlChars(newSecret)) {
      return { ok: false, error: '授权码/密码包含不支持的控制字符' };
    }
    if (!existing && !newSecret) {
      return { ok: false, error: '首次绑定必须填写邮箱授权码或应用专用密码' };
    }
    const label = String(input.label ?? existing?.label ?? (scope === 'personal' ? `个人邮箱 (${emailAddress})` : `公司邮箱 (${emailAddress})`)).trim().slice(0, 80);
    const pollRaw = input.pollIntervalMinutes !== undefined ? Number(input.pollIntervalMinutes) : existing ? Number(existing.poll_interval_minutes) : 0;
    const pollIntervalMinutes = Number.isFinite(pollRaw) ? Math.max(0, Math.min(1440, Math.round(pollRaw))) : 0;
    const fetchRaw = input.maxFetchPerSync !== undefined ? Number(input.maxFetchPerSync) : existing ? Number(existing.max_fetch_per_sync) : 20;
    const maxFetchPerSync = Number.isFinite(fetchRaw) ? Math.max(1, Math.min(50, Math.round(fetchRaw))) : 20;
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : existing ? Boolean(existing.enabled) : true;
    const departmentId = scope === 'company' ? (input.departmentId !== undefined ? (input.departmentId || null) : existing?.department_id ?? null) : null;

    return {
      ok: true,
      data: {
        label,
        scope,
        departmentId,
        emailAddress,
        providerPreset,
        protocol,
        host,
        port,
        useTls,
        username,
        folder,
        pollIntervalMinutes,
        maxFetchPerSync,
        enabled,
        newSecret,
      },
    };
  }

  public createMailbox(ctx: AuthContext, input: MailboxUpsertInput): { ok: true; mailbox: MailboxConfig } | { ok: false; status: number; error: string } {
    const normalized = this.normalizeInput(input);
    if (!normalized.ok) return { ok: false, status: 400, error: normalized.error };
    const d = normalized.data;
    if (d.scope === 'company' && !this.canManageCompanyMailboxes(ctx)) {
      return { ok: false, status: 403, error: '仅系统管理员或集成管理员可配置公司公共邮箱' };
    }
    const id = `mb-${crypto.randomUUID().slice(0, 8)}`;
    const ts = nowTimestamp();
    const secretEnc = encryptMailboxSecret(d.newSecret || '');
    this.db.db
      .prepare(
        `INSERT INTO mailboxes (
          id, label, scope, owner_user_id, department_id, email_address, provider_preset,
          protocol, host, port, use_tls, username, auth_secret_enc, folder,
          poll_interval_minutes, max_fetch_per_sync, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id, d.label, d.scope, ctx.user.id, d.departmentId, d.emailAddress, d.providerPreset,
        d.protocol, d.host, d.port, d.useTls ? 1 : 0, d.username, secretEnc, d.folder,
        d.pollIntervalMinutes, d.maxFetchPerSync, d.enabled ? 1 : 0, ts, ts
      );
    this.security.recordAudit({
      actorType: 'human',
      actorId: ctx.user.id,
      actorName: ctx.user.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: id,
      action: d.scope === 'personal' ? '绑定个人邮箱' : '配置公司公共邮箱',
      result: '成功',
      detail: `已添加 ${d.protocol.toUpperCase()} 邮箱「${d.label}」(${d.host}:${d.port}，只读同步模式)，授权码已 AES-256-GCM 加密存储。`,
    });
    return { ok: true, mailbox: this.toPublicConfig(this.getRowById(id)!, ctx) };
  }

  public updateMailbox(ctx: AuthContext, id: string, input: MailboxUpsertInput): { ok: true; mailbox: MailboxConfig } | { ok: false; status: number; error: string } {
    const existing = this.getRowById(id);
    if (!existing) return { ok: false, status: 404, error: '未找到该邮箱配置' };
    if (!this.canManageMailbox(ctx, existing)) {
      return { ok: false, status: 403, error: '无权修改该邮箱配置' };
    }
    const normalized = this.normalizeInput({ ...input, scope: existing.scope }, existing);
    if (!normalized.ok) return { ok: false, status: 400, error: normalized.error };
    const d = normalized.data;
    const protocolOrHostChanged =
      existing.protocol !== d.protocol || existing.host !== d.host || existing.folder !== d.folder;
    const secretEnc = d.newSecret ? encryptMailboxSecret(d.newSecret) : existing.auth_secret_enc;
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `UPDATE mailboxes SET
          label = ?, department_id = ?, email_address = ?, provider_preset = ?,
          protocol = ?, host = ?, port = ?, use_tls = ?, username = ?, auth_secret_enc = ?,
          folder = ?, poll_interval_minutes = ?, max_fetch_per_sync = ?, enabled = ?,
          last_imap_uid = ?, updated_at = ?
        WHERE id = ?`
      )
      .run(
        d.label, d.departmentId, d.emailAddress, d.providerPreset,
        d.protocol, d.host, d.port, d.useTls ? 1 : 0, d.username, secretEnc,
        d.folder, d.pollIntervalMinutes, d.maxFetchPerSync, d.enabled ? 1 : 0,
        protocolOrHostChanged ? 0 : existing.last_imap_uid, ts, id
      );
    this.security.recordAudit({
      actorType: 'human',
      actorId: ctx.user.id,
      actorName: ctx.user.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: id,
      action: '更新邮箱配置',
      result: '成功',
      detail: `已更新 ${d.protocol.toUpperCase()} 邮箱「${d.label}」(${d.host}:${d.port})${d.newSecret ? '，并轮换加密授权码' : ''}。`,
    });
    return { ok: true, mailbox: this.toPublicConfig(this.getRowById(id)!, ctx) };
  }

  public deleteMailbox(ctx: AuthContext, id: string): { ok: true } | { ok: false; status: number; error: string } {
    const existing = this.getRowById(id);
    if (!existing) return { ok: false, status: 404, error: '未找到该邮箱配置' };
    if (!this.canManageMailbox(ctx, existing)) {
      return { ok: false, status: 403, error: '无权删除该邮箱配置' };
    }
    this.db.db.prepare('DELETE FROM mailboxes WHERE id = ?').run(id);
    this.security.recordAudit({
      actorType: 'human',
      actorId: ctx.user.id,
      actorName: ctx.user.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: id,
      action: '解绑邮箱',
      result: '成功',
      detail: `已解绑 ${existing.scope === 'personal' ? '个人' : '公司'}邮箱「${existing.label}」，历史已导入收件箱信号不受影响。`,
    });
    return { ok: true };
  }

  public async testDraftConnection(ctx: AuthContext, input: MailboxUpsertInput): Promise<MailboxTestResult> {
    const normalized = this.normalizeInput(input);
    if (!normalized.ok) {
      return { ok: false, protocol: input.protocol || 'imap', host: input.host || '', port: Number(input.port || 0), message: normalized.error };
    }
    const d = normalized.data;
    if (d.scope === 'company' && !this.canManageCompanyMailboxes(ctx)) {
      return { ok: false, protocol: d.protocol, host: d.host, port: d.port, message: '仅系统管理员或集成管理员可测试公司公共邮箱连接' };
    }
    try {
      const res = await this.transport.testConnection({
        protocol: d.protocol,
        host: d.host,
        port: d.port,
        useTls: d.useTls,
        username: d.username,
        secret: d.newSecret || '',
        folder: d.folder,
        maxFetch: 1,
      });
      return { ok: true, protocol: d.protocol, host: d.host, port: d.port, messageCount: res.messageCount, message: res.message };
    } catch (err) {
      return {
        ok: false,
        protocol: d.protocol,
        host: d.host,
        port: d.port,
        message: `连接失败：${redactSecret(err instanceof Error ? err.message : String(err), d.newSecret)}`,
      };
    }
  }

  public async testSavedConnection(ctx: AuthContext, id: string): Promise<MailboxTestResult> {
    const row = this.getRowById(id);
    if (!row) return { ok: false, protocol: 'imap', host: '', port: 0, message: '未找到该邮箱配置' };
    if (!this.canManageMailbox(ctx, row)) {
      return { ok: false, protocol: row.protocol, host: row.host, port: row.port, message: '无权测试该邮箱连接' };
    }
    const secret = decryptMailboxSecret(row.auth_secret_enc);
    if (!secret) {
      return { ok: false, protocol: row.protocol, host: row.host, port: row.port, message: '授权码无法解密（可能因服务端未固定加密密钥且发生了重启），请重新填写授权码保存。' };
    }
    const hostErr = this.validateHostAndPort(row.host, Number(row.port));
    if (hostErr) return { ok: false, protocol: row.protocol, host: row.host, port: Number(row.port), message: hostErr };
    try {
      const res = await this.transport.testConnection({
        protocol: row.protocol,
        host: row.host,
        port: Number(row.port),
        useTls: Boolean(row.use_tls),
        username: row.username,
        secret,
        folder: row.folder || 'INBOX',
        maxFetch: 1,
      });
      return { ok: true, protocol: row.protocol, host: row.host, port: Number(row.port), messageCount: res.messageCount, message: res.message };
    } catch (err) {
      return {
        ok: false,
        protocol: row.protocol,
        host: row.host,
        port: Number(row.port),
        message: `连接失败：${redactSecret(err instanceof Error ? err.message : String(err), secret)}`,
      };
    }
  }

  public async syncMailbox(id: string, actor: { id: string; name: string }, ctx?: AuthContext): Promise<MailboxSyncResult> {
    const row = this.getRowById(id);
    const ts = nowTimestamp();
    if (!row) {
      return { ok: false, mailboxId: id, protocol: 'imap', fetchedCount: 0, ingestedCount: 0, skippedDuplicateCount: 0, createdSignalIds: [], error: '未找到该邮箱配置', syncedAt: ts };
    }
    if (ctx && !this.canViewMailbox(ctx, row)) {
      return { ok: false, mailboxId: id, protocol: row.protocol, fetchedCount: 0, ingestedCount: 0, skippedDuplicateCount: 0, createdSignalIds: [], error: '无权同步该邮箱', syncedAt: ts };
    }
    if (this.inFlightSyncs.has(id)) {
      return { ok: false, mailboxId: id, protocol: row.protocol, fetchedCount: 0, ingestedCount: 0, skippedDuplicateCount: 0, createdSignalIds: [], error: '该邮箱正在同步中，请稍候再试', syncedAt: ts };
    }

    const secret = decryptMailboxSecret(row.auth_secret_enc);
    if (!secret) {
      const errMsg = '授权码无法解密（服务重启导致临时密钥轮换或凭据为空），请在邮箱配置中重新保存授权码';
      this.recordSyncResult(id, 'error', errMsg, 0, row.last_imap_uid);
      return { ok: false, mailboxId: id, protocol: row.protocol, fetchedCount: 0, ingestedCount: 0, skippedDuplicateCount: 0, createdSignalIds: [], error: errMsg, syncedAt: ts };
    }

    const hostErr = this.validateHostAndPort(row.host, Number(row.port));
    if (hostErr) {
      this.recordSyncResult(id, 'error', hostErr, 0, row.last_imap_uid);
      return { ok: false, mailboxId: id, protocol: row.protocol, fetchedCount: 0, ingestedCount: 0, skippedDuplicateCount: 0, createdSignalIds: [], error: hostErr, syncedAt: ts };
    }

    this.inFlightSyncs.add(id);
    try {
      const seenRows = this.db.db
        .prepare('SELECT message_uid, message_id FROM mailbox_seen_messages WHERE mailbox_id = ?')
        .all(id) as Array<{ message_uid: string; message_id: string | null }>;
      const seenUids = new Set(seenRows.map((r) => r.message_uid));
      const seenMsgIds = new Set(seenRows.map((r) => r.message_id).filter((m): m is string => Boolean(m)));

      const fetched = await this.transport.fetchMessages({
        protocol: row.protocol,
        host: row.host,
        port: Number(row.port),
        useTls: Boolean(row.use_tls),
        username: row.username,
        secret,
        folder: row.folder || 'INBOX',
        maxFetch: Number(row.max_fetch_per_sync || 20),
        lastImapUid: Number(row.last_imap_uid || 0),
        seenUids,
      });

      const createdSignalIds: string[] = [];
      let skippedDuplicateCount = 0;

      for (const msg of fetched.messages) {
        if (seenUids.has(msg.uid) || (msg.messageId && seenMsgIds.has(msg.messageId))) {
          skippedDuplicateCount += 1;
          continue;
        }
        const hashSource = msg.messageId || `${row.id}:${msg.uid}:${msg.subject}:${msg.dateIso}`;
        const extId = `EML-${row.id.slice(-4)}-${crypto.createHash('sha256').update(hashSource).digest('hex').slice(0, 12)}`;
        const attachLine = msg.attachmentNames.length > 0 ? `\n附件清单：${msg.attachmentNames.join('、')}` : '';
        const scopeLabel = row.scope === 'personal' ? '个人邮箱' : '公司邮箱';
        const formattedRaw =
          `【${scopeLabel} · ${row.label}】\n` +
          `发件人：${msg.from}\n` +
          (msg.to ? `收件人：${msg.to}\n` : '') +
          `时间：${msg.dateIso}\n` +
          `主题：${msg.subject}${attachLine}\n\n` +
          `${msg.bodyText}`;

        const sig = this.fieldCollection.ingestSignal({
          sourceId: `mailbox:${row.id}`,
          sourceSystem: '邮件',
          sourceExternalId: extId,
          title: msg.subject,
          rawContent: formattedRaw,
          actorId: actor.id,
          actorName: actor.name,
          relatedUserIds: row.scope === 'personal' ? [row.owner_user_id] : [row.owner_user_id],
        });

        this.db.db
          .prepare(
            `INSERT OR IGNORE INTO mailbox_seen_messages (mailbox_id, message_uid, message_id, signal_id, received_at, seen_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(row.id, msg.uid, msg.messageId || null, sig.id, msg.dateIso, nowTimestamp());
        seenUids.add(msg.uid);
        if (msg.messageId) seenMsgIds.add(msg.messageId);
        createdSignalIds.push(sig.id);
      }

      const nextImapUid = Math.max(Number(row.last_imap_uid || 0), Number(fetched.highestImapUid || 0));
      this.recordSyncResult(id, 'ok', null, createdSignalIds.length, nextImapUid);

      this.security.recordAudit({
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.name,
        category: '系统集成',
        entityType: 'Source',
        entityId: id,
        action: '同步邮箱消息',
        result: '成功',
        detail: `${row.protocol.toUpperCase()}「${row.label}」只读同步完成：拉取 ${fetched.messages.length} 封，新入库 ${createdSignalIds.length} 封，去重跳过 ${skippedDuplicateCount} 封。`,
      });

      return {
        ok: true,
        mailboxId: id,
        protocol: row.protocol,
        fetchedCount: fetched.messages.length,
        ingestedCount: createdSignalIds.length,
        skippedDuplicateCount,
        createdSignalIds,
        syncedAt: nowTimestamp(),
      };
    } catch (err) {
      const safeErr = redactSecret(err instanceof Error ? err.message : String(err), secret);
      this.recordSyncResult(id, 'error', safeErr, 0, Number(row.last_imap_uid || 0));
      this.security.recordAudit({
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.name,
        category: '系统集成',
        entityType: 'Source',
        entityId: id,
        action: '同步邮箱消息失败',
        result: '失败',
        detail: `${row.protocol.toUpperCase()}「${row.label}」同步失败：${safeErr}`,
      });
      return {
        ok: false,
        mailboxId: id,
        protocol: row.protocol,
        fetchedCount: 0,
        ingestedCount: 0,
        skippedDuplicateCount: 0,
        createdSignalIds: [],
        error: safeErr,
        syncedAt: nowTimestamp(),
      };
    } finally {
      this.inFlightSyncs.delete(id);
    }
  }

  private recordSyncResult(id: string, status: 'ok' | 'error', error: string | null, count: number, lastImapUid: number): void {
    this.db.db
      .prepare(
        `UPDATE mailboxes SET last_sync_at = ?, last_sync_status = ?, last_sync_error = ?, last_sync_count = ?, last_imap_uid = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nowTimestamp(), status, error, count, lastImapUid, nowTimestamp(), id);
  }

  public async runDuePolls(): Promise<void> {
    const rows = this.db.db
      .prepare('SELECT * FROM mailboxes WHERE enabled = 1 AND poll_interval_minutes > 0')
      .all() as unknown as MailboxRow[];
    const now = Date.now();
    for (const row of rows) {
      if (this.inFlightSyncs.has(row.id)) continue;
      const lastMs = row.last_sync_at ? Date.parse(row.last_sync_at.replace(' ', 'T')) : 0;
      const intervalMs = Math.max(1, Number(row.poll_interval_minutes || 0)) * 60_000;
      if (!lastMs || Number.isNaN(lastMs) || now - lastMs >= intervalMs) {
        const owner = this.db.getUsers().find((u) => u.id === row.owner_user_id);
        await this.syncMailbox(row.id, { id: row.owner_user_id, name: owner?.name || '邮箱定时同步' });
      }
    }
  }
}
