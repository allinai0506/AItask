import path from 'node:path';

const PLACEHOLDER_SECRET_PATTERNS: RegExp[] = [
  /^my[_-].*(key|secret|token|password|url)$/i,
  /^your[_-].*(key|secret|token|password|url)$/i,
  /^(change[-_]?me|replace[-_]?me|placeholder|example|dummy|sample)$/i,
  /^internal-gateway-token$/i,
  /^local-private-key$/i,
  /^<.*>$/,
];

const WEAK_PRODUCTION_PASSWORDS = new Set([
  'haflow@2026',
  'password',
  '123456',
  '12345678',
  'admin123',
  'admin@123',
  'qwerty123',
  'root1234',
]);

export function isProductionMode(): boolean {
  const nodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
  const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();
  return nodeEnv === 'production' || appEnv === 'production';
}

export function isPlaceholderSecretValue(value: string | undefined): boolean {
  const trimmed = (value || '').trim();
  if (!trimmed) return false;
  return PLACEHOLDER_SECRET_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function readConfiguredSecret(envName: string): string {
  const raw = (process.env[envName] || '').trim();
  if (!raw || isPlaceholderSecretValue(raw)) {
    return '';
  }
  return raw;
}

export function resolveDbPath(explicitDbPath?: string): string {
  const candidate =
    explicitDbPath ||
    (process.env.DB_PATH || '').trim() ||
    (process.env.HAFLOW_DB_PATH || '').trim() ||
    path.resolve(process.cwd(), 'data', 'haflow.sqlite');
  if (candidate === ':memory:') {
    return ':memory:';
  }
  return path.resolve(candidate);
}

export function resolveBackupDir(dbPath: string, explicitBackupDir?: string): string {
  const configured = (explicitBackupDir || process.env.DB_BACKUP_DIR || '').trim();
  if (configured) {
    return path.resolve(configured);
  }
  if (dbPath === ':memory:') {
    return path.resolve(process.cwd(), 'data', 'backups');
  }
  return path.resolve(path.dirname(dbPath), 'backups');
}

export function resolveBackupRetentionCount(explicitCount?: number): number {
  const candidate =
    explicitCount !== undefined
      ? explicitCount
      : Number((process.env.DB_BACKUP_RETENTION_COUNT || '').trim());
  if (Number.isInteger(candidate) && candidate >= 1 && candidate <= 365) {
    return candidate;
  }
  return 14;
}

export interface RuntimeSecurityConfigReport {
  ok: boolean;
  isProduction: boolean;
  errors: string[];
  warnings: string[];
  summary: {
    adminInitialPasswordConfigured: boolean;
    demoAccountsDisabled: boolean;
    strictWebhookSignature: boolean;
    llmProvider: 'gemini' | 'openai_compatible';
    llmConfigured: boolean;
    configuredConnectorSecretCount: number;
    placeholderSecretsDetected: string[];
    usingLegacyDbPathAlias: boolean;
    sessionTtlMinutes: number;
    sessionIdleMinutes: number;
  };
}

const SECRET_ENV_NAMES = [
  'GEMINI_API_KEY',
  'LLM_API_KEY',
  'ADMIN_INITIAL_PASSWORD',
  'SESSION_SECRET',
  'DINGTALK_APP_SECRET',
  'FEISHU_APP_SECRET',
  'WECOM_AGENT_SECRET',
  'SAP_API_TOKEN',
  'YONYOU_APP_SECRET',
  'KINGDEE_APP_SECRET',
  'WEAVER_TOKEN',
  'TENCENT_MEETING_SECRET_KEY',
  'TENCENT_MEETING_WEBHOOK_TOKEN',
  'TENCENT_MEETING_WEBHOOK_AES_KEY',
] as const;

const CONNECTOR_SECRET_ENV_NAMES = [
  'DINGTALK_APP_SECRET',
  'FEISHU_APP_SECRET',
  'WECOM_AGENT_SECRET',
  'SAP_API_TOKEN',
  'YONYOU_APP_SECRET',
  'KINGDEE_APP_SECRET',
  'WEAVER_TOKEN',
  'TENCENT_MEETING_SECRET_KEY',
] as const;

export function validateRuntimeSecurityConfig(options?: {
  dbPath?: string;
  strictProduction?: boolean;
}): RuntimeSecurityConfigReport {
  const isProd = isProductionMode();
  const errors: string[] = [];
  const warnings: string[] = [];

  const placeholderSecretsDetected: string[] = [];
  for (const name of SECRET_ENV_NAMES) {
    const raw = (process.env[name] || '').trim();
    if (raw && isPlaceholderSecretValue(raw)) {
      placeholderSecretsDetected.push(name);
    }
  }
  if (placeholderSecretsDetected.length > 0) {
    const msg = `检测到未替换的示例占位符密钥环境变量: ${placeholderSecretsDetected.join(', ')}`;
    if (isProd) {
      errors.push(msg);
    } else {
      warnings.push(msg);
    }
  }

  // Legacy DB path env alias check
  const usingLegacyDbPathAlias = Boolean(
    !(process.env.DB_PATH || '').trim() && (process.env.HAFLOW_DB_PATH || '').trim()
  );
  if (usingLegacyDbPathAlias) {
    warnings.push('检测到旧环境变量 HAFLOW_DB_PATH，请统一迁移至标准环境变量 DB_PATH');
  }

  // Persistence check in strict production startup
  const effectiveDbPath = resolveDbPath(options?.dbPath);
  if (isProd && options?.strictProduction && effectiveDbPath === ':memory:') {
    errors.push('生产环境严禁使用内存数据库 (:memory:)，请通过 DB_PATH 指定持久化 SQLite 文件路径');
  }

  // Admin initial password strength validation in production
  const rawAdminPass = (process.env.ADMIN_INITIAL_PASSWORD || '').trim();
  const adminInitialPasswordConfigured = Boolean(rawAdminPass) && !isPlaceholderSecretValue(rawAdminPass);
  if (isProd && rawAdminPass) {
    const tooShort = rawAdminPass.length < 12;
    const weakPattern = !/[a-zA-Z]/.test(rawAdminPass) || !/[0-9]/.test(rawAdminPass);
    const knownWeak = WEAK_PRODUCTION_PASSWORDS.has(rawAdminPass.toLowerCase());
    if (tooShort || weakPattern || knownWeak) {
      errors.push(
        '生产环境配置的 ADMIN_INITIAL_PASSWORD 强度不足（至少 12 位、含字母和数字且禁止使用默认弱密码）'
      );
    }
  }

  // Demo password warning in production
  if (isProd && (process.env.DEMO_USER_PASSWORD || '').trim()) {
    warnings.push('生产环境已自动忽略 DEMO_USER_PASSWORD 并禁用所有演示账号登录，建议从生产环境变量中移除该项');
  }

  // LLM provider configuration check
  const llmProvider: 'gemini' | 'openai_compatible' =
    (process.env.LLM_PROVIDER || 'gemini').trim() === 'openai_compatible'
      ? 'openai_compatible'
      : 'gemini';
  const llmConfigured =
    llmProvider === 'openai_compatible'
      ? Boolean((process.env.LLM_BASE_URL || '').trim() && (process.env.LLM_MODEL || '').trim())
      : Boolean(readConfiguredSecret('GEMINI_API_KEY'));

  if (isProd && llmProvider === 'openai_compatible' && llmConfigured && !readConfiguredSecret('LLM_API_KEY')) {
    warnings.push('生产环境使用私有模型网关 (LLM_PROVIDER=openai_compatible) 但未配置 LLM_API_KEY，请确认内网网关已做网络隔离');
  }

  // Session TTL bounds
  const ttlRaw = Number(process.env.SESSION_TTL_MINUTES);
  const idleRaw = Number(process.env.SESSION_IDLE_MINUTES);
  const sessionTtlMinutes = Number.isFinite(ttlRaw) && ttlRaw >= 5 ? ttlRaw : 480;
  const sessionIdleMinutes = Number.isFinite(idleRaw) && idleRaw >= 5 ? idleRaw : 120;
  if (sessionIdleMinutes > sessionTtlMinutes) {
    warnings.push('SESSION_IDLE_MINUTES 大于 SESSION_TTL_MINUTES，空闲超时将在会话绝对过期前失效');
  }

  const strictWebhookSignature =
    isProd || (process.env.CONNECTOR_STRICT_WEBHOOK_SIGNATURE || '').trim().toLowerCase() === 'true';

  const configuredConnectorSecretCount = CONNECTOR_SECRET_ENV_NAMES.filter((k) =>
    Boolean(readConfiguredSecret(k))
  ).length;

  return {
    ok: errors.length === 0,
    isProduction: isProd,
    errors,
    warnings,
    summary: {
      adminInitialPasswordConfigured,
      demoAccountsDisabled: isProd,
      strictWebhookSignature,
      llmProvider,
      llmConfigured,
      configuredConnectorSecretCount,
      placeholderSecretsDetected,
      usingLegacyDbPathAlias,
      sessionTtlMinutes,
      sessionIdleMinutes,
    },
  };
}
