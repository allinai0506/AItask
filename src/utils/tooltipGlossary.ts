/**
 * Enterprise Glossary & Action Button Tooltip Resolver.
 * Provides plain-Chinese explanations for all technical acronyms, security jargon,
 * and important / caution action buttons across HAFlow.
 */

export interface GlossaryEntry {
  term: string;
  fullName: string;
  summary: string;
  aliases?: string[];
}

export interface ResolvedTooltip {
  title: string;
  description: string;
  extraNotes?: Array<{ term: string; text: string }>;
  tone: 'info' | 'caution';
}

export const TERM_GLOSSARY: ReadonlyArray<GlossaryEntry> = [
  {
    term: 'OBO',
    fullName: 'On-Behalf-Of（代表用户执行 / 权限继承）',
    summary: 'AI 智能体替人执行任务时，有效权限 = 调用人有效权限 ∩ 智能体密级上限，严禁越权提级。',
    aliases: ['On-Behalf-Of'],
  },
  {
    term: 'SoD',
    fullName: 'Separation of Duties（职责分离 / 角色互斥）',
    summary: '互相制衡的权力不可兼任（如组织管理、角色授权、审计查看三员互斥），触发冲突直接硬拦截。',
    aliases: ['Separation of Duties'],
  },
  {
    term: 'JIT',
    fullName: 'Just-In-Time（即时按需临时提权）',
    summary: '日常保持最小权限，业务临时需要时自助申请 24h / 3天 / 7天 限时权限，审批生效、到期自动回收。',
    aliases: ['Just-In-Time'],
  },
  {
    term: 'Fail-Closed',
    fullName: '故障关闭 / 安全兜底拦截',
    summary: '缺少密钥、凭据或校验异常时宁可拒绝执行并明确报错，绝不放行或伪造成功结果。',
  },
  {
    term: 'WAL',
    fullName: 'Write-Ahead Logging（预写式日志）',
    summary: 'SQLite 高并发持久化模式：先写日志再落盘，支持读写并发与在线热备份，降低意外断电损库风险。',
  },
  {
    term: 'ABAC',
    fullName: 'Attribute-Based Access Control（基于属性的访问控制）',
    summary: '在角色权限之外，结合部门、密级、外包/内部身份、资源标签等动态条件自动放行或拒绝。',
  },
  {
    term: 'Four-Eyes Principle',
    fullName: '四眼原则 / 双人复核',
    summary: '高危权限变更与临时提权必须一人发起、另一人复核审批，系统硬拦截申请人自批。',
    aliases: ['Four-Eyes', '四眼原则'],
  },
  {
    term: 'Access Recertification',
    fullName: '定期权限复核 / 季度清权',
    summary: '按季度盘点员工持有的高危角色、代理委托与白名单，逐项确认保留或一键回收冗余权限。',
  },
  {
    term: 'RBAC',
    fullName: 'Role-Based Access Control（基于角色的访问控制）',
    summary: '按岗位角色统一分配动作权限与数据可见范围，支持一人多角色并集授权。',
  },
  {
    term: 'ACL',
    fullName: 'Access Control List（单条资源访问白/黑名单）',
    summary: '针对单条任务、项目或文档单独配置特例放行（白名单）或定向封禁（黑名单），支持到期自动失效。',
  },
  {
    term: 'Deny-Overrides',
    fullName: '拒绝优先仲裁原则',
    summary: '当多条权限规则同时命中时，显式拒绝（黑名单 / ABAC 拒绝）优先级永远高于放行规则。',
  },
  {
    term: 'JML',
    fullName: 'Joiner-Mover-Leaver（入职/调岗/离职权限生命周期）',
    summary: '员工调岗或停用离职时，自动扫描并一键清理其名下代理委托、子管理员、临时角色与资源白名单。',
  },
  {
    term: 'Scoped Role Binding',
    fullName: '按人绑定角色作用域',
    summary: '同一角色授给不同成员时可各自指定管辖部门子树，避免为每个部门重复建角色（角色爆炸）。',
  },
  {
    term: 'Kill-Switch',
    fullName: '全局急停开关 / 一键熔断',
    summary: '发现异常时一键切断某项企业技能的调用入口，所有运行中与后续请求立即硬拦截并写审计。',
  },
  {
    term: 'SSO',
    fullName: 'Single Sign-On（企业单点登录）',
    summary: '接入企业身份提供商（如企微、钉钉、SAML/OIDC），实现一套账号统一登录与权限同步。',
  },
  {
    term: 'SAML',
    fullName: 'Security Assertion Markup Language（企业身份认证标准）',
    summary: '大型政企常用的单点登录协议，用于在身份提供方（IdP）与业务系统间安全传递登录凭证。',
  },
  {
    term: 'OIDC',
    fullName: 'OpenID Connect（现代身份认证协议）',
    summary: '基于 OAuth 2.0 的标准企业单点登录协议，常用于现代云身份平台集成。',
  },
  {
    term: 'OAuth',
    fullName: 'OAuth 2.0（开放授权协议）',
    summary: '允许用户通过企业微信等第三方身份安全授权登录，无需向本系统暴露原密码。',
    aliases: ['OAuth2'],
  },
  {
    term: 'SCIM',
    fullName: '跨域身份管理系统协议',
    summary: '用于在 HR / 身份目录与本系统之间自动化同步组织架构、入离职与部门变更的标准接口。',
  },
  {
    term: 'RAG',
    fullName: 'Retrieval-Augmented Generation（检索增强生成）',
    summary: 'AI 回答前先按用户权限与密级检索企业真实知识库条款作为依据，杜绝凭空编造。',
  },
  {
    term: 'DAG',
    fullName: 'Directed Acyclic Graph（有向无环图编排）',
    summary: '将复杂任务拆解为带前后置依赖的步骤图，按拓扑顺序自动调度执行并支持高风险步骤人工审批。',
  },
  {
    term: 'LLM',
    fullName: 'Large Language Model（大语言模型）',
    summary: '驱动智能研判、合同审查与规划的大模型引擎，密钥仅存服务端环境变量。',
  },
  {
    term: 'SOP',
    fullName: 'Standard Operating Procedure（标准作业流程）',
    summary: '指导智能体按步骤取数、核验与输出结论的标准化操作指令。',
  },
  {
    term: 'SKILL.md',
    fullName: '2026 Agent Skills 开放标准描述文件',
    summary: '包含元数据、入参契约、工具调用示例与 SOP 的标准化技能包格式，便于跨环境导入导出。',
  },
  {
    term: 'SSRF',
    fullName: 'Server-Side Request Forgery（服务端请求伪造防护）',
    summary: '连接器外发请求前强制校验目标地址，拦截非法内网探测与危险协议跳转。',
  },
  {
    term: 'SQLite',
    fullName: '嵌入式关系型持久化数据库',
    summary: '本地单文件高可靠事务数据库，配合 WAL 模式支持并发读取、哈希链审计与在线热备份。',
  },
  {
    term: 'CSV',
    fullName: '逗号分隔表格文件（可用 Excel 打开）',
    summary: '导出时自动进行表格公式注入防护，并在文件首行写入操作人、时间与密级防泄密水印。',
  },
  {
    term: 'JSON',
    fullName: '结构化数据交换格式',
    summary: '面向接口联调与系统存档的标准数据格式，分析导出时同步附带防泄密溯源水印字段。',
  },
  {
    term: 'YAML',
    fullName: '结构化配置头格式',
    summary: '常用于 SKILL.md 顶部定义技能名称、版本、权限与参数元信息的简洁配置语法。',
  },
  {
    term: 'Webhook',
    fullName: '事件回调接口',
    summary: '外部系统（如企微、钉钉、OA）产生消息或审批变化时，主动向本系统推送数据的实时通知通道。',
  },
  {
    term: 'ERP',
    fullName: 'Enterprise Resource Planning（企业资源计划系统）',
    summary: '如金蝶、用友、SAP 等财务与供应链核心系统，本平台通过受控连接器实现只读对账或审批后回写。',
  },
  {
    term: 'OA',
    fullName: 'Office Automation（协同办公系统）',
    summary: '如泛微 OA 等企业审批与公文流转平台，可通过认证网关对接流程与待办。',
  },
  {
    term: 'MES',
    fullName: '制造执行系统',
    summary: '车间生产排程、工单进度与质量追溯系统。',
  },
  {
    term: 'WMS',
    fullName: '仓储管理系统',
    summary: '仓库出入库、库存台账与物流履约管理系统。',
  },
  {
    term: 'CRM',
    fullName: '客户关系管理系统',
    summary: '客户线索、商机跟进与合同回款管理系统。',
  },
  {
    term: 'API',
    fullName: 'Application Programming Interface（应用程序接口）',
    summary: '系统间安全传输数据与触发动作的标准通信协议接口。',
  },
  {
    term: 'P0',
    fullName: '最高紧急优先级（P0 级）',
    summary: '核心阻断或重大经营风险事项；在 AI 治理红线下 P0 动作强制由人工审批放行。',
  },
  {
    term: 'P1',
    fullName: '高优先级（P1 级）',
    summary: '重要且需优先排期交付的关键任务事项。',
  },
  {
    term: 'SLA',
    fullName: 'Service Level Agreement（服务时效承诺）',
    summary: '任务响应、审批流转或故障处理的约定截止时限，超时将触发风险预警催办。',
  },
  {
    term: 'KPI',
    fullName: 'Key Performance Indicator（关键绩效指标）',
    summary: '衡量组织交付、按期完成率与战略目标对齐度的核心量化指标。',
  },
  {
    term: 'PDA',
    fullName: '手持移动终端',
    summary: '适用于一线现场/仓库人员的移动端自适应操作视图。',
  },
  {
    term: 'EPC',
    fullName: '工程总承包（设计-采购-施工一体化）',
    summary: '涵盖工程设计、设备采购与施工建设全流程的总承包项目模式。',
  },
  {
    term: 'oMLX',
    fullName: '本地 Apple Silicon 大模型推理网关',
    summary: '运行在本地 Mac 的 OpenAI 兼容推理服务，私有化部署可不填 API Key 直连。',
  },
  {
    term: 'OpenRouter',
    fullName: '多模型统一聚合网关',
    summary: '通过标准 OpenAI 兼容接口路由调用多家主流大模型的聚合服务。',
  },
  {
    term: 'IdP',
    fullName: 'Identity Provider（企业身份提供方）',
    summary: '统一管理企业员工账号与登录认证的目录服务（如 AD / Azure AD / Okta / 企微）。',
  },
];

const GLOSSARY_BY_UPPER = new Map<string, GlossaryEntry>();
for (const entry of TERM_GLOSSARY) {
  GLOSSARY_BY_UPPER.set(entry.term.toUpperCase(), entry);
  for (const alias of entry.aliases || []) {
    GLOSSARY_BY_UPPER.set(alias.toUpperCase(), entry);
  }
}

// Sort keys longest-first so "Four-Eyes Principle" matches before "Four-Eyes", "SKILL.md" before "SKILL"
const ALL_MATCH_TOKENS = Array.from(GLOSSARY_BY_UPPER.keys()).sort((a, b) => b.length - a.length);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ASCII-aware boundary: ensure token is not embedded inside another English word (e.g., "OA" inside "BOARD")
const TERM_MATCH_REGEX = new RegExp(
  `(?<![A-Za-z0-9])(${ALL_MATCH_TOKENS.map(escapeRegex).join('|')})(?![A-Za-z0-9])`,
  'gi'
);

export function getGlossaryEntry(term: string): GlossaryEntry | undefined {
  return GLOSSARY_BY_UPPER.get(term.trim().toUpperCase());
}

export function findGlossaryEntriesInText(text: string, maxItems = 3): GlossaryEntry[] {
  if (!text || text.length > 260) return [];
  const seen = new Set<string>();
  const results: GlossaryEntry[] = [];
  TERM_MATCH_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TERM_MATCH_REGEX.exec(text)) !== null) {
    const entry = GLOSSARY_BY_UPPER.get(match[1].toUpperCase());
    if (entry && !seen.has(entry.term)) {
      seen.add(entry.term);
      results.push(entry);
      if (results.length >= maxItems) break;
    }
  }
  return results;
}

interface ButtonTooltipRule {
  pattern: RegExp;
  title: string;
  description: string;
  tone?: 'info' | 'caution';
}

const BUTTON_TOOLTIP_RULES: ReadonlyArray<ButtonTooltipRule> = [
  // ---- High-attention / Caution / Destructive buttons ----
  {
    pattern: /立即熔断|急停/,
    title: '高危注意 · 立即熔断技能',
    description: '将立刻全局阻断所有智能体调用此技能并写入只追加审计日志，确认无关键运行任务受影响后再操作。',
    tone: 'caution',
  },
  {
    pattern: /重置演示库/,
    title: '注意 · 重置演示数据',
    description: '将清空当前非审计业务演示数据并恢复初始演示样本；只追加审计日志永久保留，生产环境禁止重置。',
    tone: 'caution',
  },
  {
    pattern: /提前撤销|撤销委托|撤销子管理员|撤销/,
    title: '注意 · 立即撤销授权',
    description: '撤销后对方相应的代理或分级管理权限即刻失效，该操作不可逆并会写入审计日志。',
    tone: 'caution',
  },
  {
    pattern: /一键回收|回收权限/,
    title: '注意 · 一键回收权限',
    description: '立即从目标成员名下收回此项角色、代理或资源白名单权限并落库审计。',
    tone: 'caution',
  },
  {
    pattern: /删除|移除/,
    title: '注意 · 删除操作不可恢复',
    description: '将永久删除当前条目并记录操作审计；若存在依赖关联，系统会自动安全拦截。',
    tone: 'caution',
  },
  {
    pattern: /驳回|拒绝/,
    title: '注意 · 驳回当前申请/动作',
    description: '驳回后该请求或智能体提案不会被执行，驳回意见将永久归档至审计流水。',
    tone: 'caution',
  },
  {
    pattern: /停用/,
    title: '注意 · 停用将立即生效',
    description: '停用成员会即刻吊销其所有在线会话，并可联动清理其代理、子管理员与白名单等衍生权限（JML）。',
    tone: 'caution',
  },
  {
    pattern: /注入异常|模拟失败/,
    title: '注意 · 注入执行异常',
    description: '将把当前步骤标记为异常状态，用于演练或触发智能体重规划与人工接管。',
    tone: 'caution',
  },
  {
    pattern: /退出登录/,
    title: '退出当前账号会话',
    description: '吊销当前服务端登录令牌并清除安全 Cookie，返回登录页面。',
    tone: 'caution',
  },

  // ---- IAM / Security / Governance buttons ----
  {
    pattern: /JIT\s*临时提权|发起\s*JIT/i,
    title: 'JIT 临时提权自助申请',
    description: '按需申请 24 小时 / 3 天 / 7 天限时访问权限，接入双人复核审批流，审批通过生效、到期自动回收。',
  },
  {
    pattern: /角色互斥规则|SoD/i,
    title: '职责分离与角色互斥（SoD）',
    description: '管理三员互斥及自定义冲突角色组；触发冲突时在建人、改角、委托与提权全入口强制拦截。',
  },
  {
    pattern: /智能体\s*OBO|OBO\s*密级/i,
    title: 'AI 智能体 OBO 密级护栏',
    description: '为每个智能体设置密级封顶上限与调用人权限交集规则（有效权限 = 调用人权限 ∩ 智能体上限）。',
  },
  {
    pattern: /资源白名单与\s*ABAC|新建\s*ABAC|新增资源\s*ACL/i,
    title: '单条资源 ACL 与 ABAC 属性规则',
    description: '对特定任务/项目/文档配置定向放行或黑名单封禁，或按部门/密级/身份配置动态访问策略（拒绝优先）。',
  },
  {
    pattern: /双人审批|季度复核|发起.*复核/,
    title: '四眼原则双人审批与季度权限复核',
    description: '审批高危权限变更与 JIT 临时提权（严禁自批），或发起全员季度权限盘点并一键回收冗余权限。',
  },
  {
    pattern: /子公司分级子管理员|新建子管理员/,
    title: '子公司分级授权子管理员',
    description: '将指定子公司/部门子树内的人员与角色日常管理权委派给分支管理员，严格限制不可越界管理总部或高管。',
  },
  {
    pattern: /代理委托|新建代理委托/,
    title: '请假/出差临时代理委托',
    description: '限时授权同事代为审批或代管部门（严格单跳不可转委托、自动剔除三员管理权、到期自动回收）。',
  },
  {
    pattern: /有效权限诊断|运行实时访问判定|重新计算/,
    title: '服务端实时权限诊断与模拟',
    description: '直连服务端真实安全引擎重算最终合并权限、数据范围与密级上限，不产生任何数据修改。',
  },
  {
    pattern: /校验哈希链/,
    title: '审计日志防篡改哈希链校验',
    description: '逐条重算数据库只追加审计日志的 SHA-256 哈希链并核验触发器保护状态，确保记录未被篡改。',
  },
  {
    pattern: /恢复启用/,
    title: '恢复启用该技能',
    description: '解除全局急停熔断状态，恢复智能体按既有角色白名单和红线策略调用此技能。',
  },
  {
    pattern: /执行策略校验|去沙箱验证|策略沙箱验证/,
    title: '零成本 AI 治理策略沙箱校验',
    description: '不消耗大模型 Token，直接用服务端治理引擎实测当前急停开关、角色白名单与金额红线的拦截效果。',
  },
  {
    pattern: /保存治理策略|保存角色白名单|保存策略/,
    title: '保存并实时生效治理策略',
    description: '写入 SQLite 持久化库并立即作用于所有智能体与审批引擎，同时写入不可篡改审计日志。',
  },
  {
    pattern: /批准|通过|放行|同意/,
    title: '批准并执行当前审批项',
    description: '确认核验无误后批准放行，审批人与审批意见将永久记录至审计日志。',
  },

  // ---- Core Platform / Operations / Export / AI buttons ----
  {
    pattern: /立即执行在线热备份|热备份/,
    title: 'SQLite WAL 在线热备份',
    description: '在不中断服务的前提下创建一致性数据库热备份文件，用于灾备与回滚保障。',
  },
  {
    pattern: /导出\s*CSV|^CSV$/i,
    title: '导出带防泄密水印的 CSV 表格',
    description: '自动防 Excel 公式注入，并在文件首行嵌入导出人、时间与密级防泄密追踪水印。',
  },
  {
    pattern: /导出\s*JSON|^JSON$/i,
    title: '导出带防泄密水印的 JSON 数据',
    description: '导出结构化数据文件，并在头部自动写入防泄密溯源水印元数据。',
  },
  {
    pattern: /新建企业技能/,
    title: '打开企业技能编排工坊',
    description: '零代码创建受控企业技能，支持入参契约、知识库/连接器绑定、工具调用示例与 SKILL.md 导入导出。',
  },
  {
    pattern: /沙箱试跑/,
    title: '在隔离沙箱中试跑该技能',
    description: '使用模拟入参实时验证技能的数据取数、规则核验与输出效果，便于上线前验收。',
  },
  {
    pattern: /编辑编排/,
    title: '编辑企业技能编排配置',
    description: '修改该自定义技能的入参、绑定数据源、执行 SOP 及 RBAC 角色可用范围。',
  },
  {
    pattern: /AI\s*编排\s*DAG|DAG/i,
    title: '智能编排 DAG 执行计划',
    description: '将目标任务自动拆解为带依赖顺序的受控工具步骤图，高风险步骤强制人工审批。',
  },
  {
    pattern: /联调测试/,
    title: '发起真实连接器联调探针',
    description: '使用服务端环境变量凭据发起一次真实受控测试请求；未配置凭据时严格 Fail-Closed 拦截。',
  },
  {
    pattern: /目录同步与\s*SSO|应用增量/i,
    title: '企业组织目录同步与单点登录',
    description: '配置企业微信/钉钉/SAML/OIDC 单点登录，或将外部组织增量同步至本地组织库。',
  },
  {
    pattern: /切换光伏演示包/,
    title: '一键切换工商业光伏行业演示包',
    description: '将演示业务样本切换为光伏投资建设运营场景（不影响只追加审计日志）。',
  },
  {
    pattern: /全局检索/,
    title: '全局语义与台账检索（Ctrl/Cmd + K）',
    description: '在本人权限与密级范围内快速检索任务、项目、文档与知识条目。',
  },
  {
    pattern: /通知与审批中心/,
    title: '打开通知与待办审批抽屉',
    description: '集中查看待审批任务、高风险动作放行与系统风险预警通知。',
  },
  {
    pattern: /新建任务/,
    title: '新建工作事项（严格七要素校验）',
    description: '创建正式任务需补齐目标、责任人、起止时间、优先级、验收标准与所属项目，缺项仅可暂存「待确认」。',
  },
  {
    pattern: /复制配置模板/,
    title: '复制服务端环境变量配置模板',
    description: '复制标准 .env 环境变量片段；大模型密钥仅通过服务端环境变量注入，不落明文到前端或数据库。',
  },
  {
    pattern: /展开全部专业菜单/,
    title: '切换为全功能专业导航视图',
    description: '展开任务执行、风险监控、系统集成、组织权限与审计等全部专业管理模块。',
  },
  {
    pattern: /返回精简高管工作台/,
    title: '切换回高管精简聚焦视图',
    description: '聚焦今日工作台、合规审查、知识库、AI 专项排查与经营复盘五大高频入口。',
  },
  {
    pattern: /新增成员|新建成员/,
    title: '新增企业组织成员',
    description: '创建新员工或外部外包协作者账号，支持设置主/兼职部门、直属汇报上级及按人绑定角色作用域。',
  },
  {
    pattern: /新建部门|新增部门/,
    title: '新建组织部门节点',
    description: '在组织树中新增一级或下级子部门（支持多级嵌套与自动防循环校验）。',
  },
  {
    pattern: /新建角色|新增角色/,
    title: '新建自定义 RBAC 角色',
    description: '自定义角色的功能动作权限、6 档数据可见范围与密级访问上限。',
  },
  {
    pattern: /发起权限变更申请/,
    title: '发起高危权限变更单（双人复核）',
    description: '提交成员角色或资源权限变更申请，须由另一名管理员按四眼原则复核通过后自动执行。',
  },
  {
    pattern: /新增资源白\/黑名单/,
    title: '新增单条资源 ACL 白/黑名单',
    description: '为单条任务、项目或知识文档设置定向放行或拒绝规则，支持有效期自动失效（拒绝优先）。',
  },
  {
    pattern: /配置角色/,
    title: '配置成员角色与部门作用域',
    description: '支持一人多角色并集授权、临时角色有效期及按人绑定独立管辖部门，自动触发 SoD 互斥校验。',
  },
  {
    pattern: /修改密码/,
    title: '修改当前账号登录密码',
    description: '修改成功后保留当前会话，并自动吊销其他设备上的旧登录会话。',
  },
  {
    pattern: /刷新/,
    title: '刷新最新实时数据',
    description: '从服务端重新拉取当前视图的最新状态与统计数据。',
  },
  {
    pattern: /保存|确认生效|确认修改/,
    title: '保存并提交当前变更',
    description: '校验合法性后将变更持久化写入服务端数据库并记录审计日志。',
  },
];

function normalizeLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function resolveButtonTooltip(
  el: HTMLElement
): ResolvedTooltip | null {
  const ariaLabel = normalizeLabel(el.getAttribute('aria-label') || '');
  const textContent = normalizeLabel(el.textContent || '');
  const label = ariaLabel || textContent;
  if (!label) return null;

  const isDangerStyle =
    el.className.includes('text-red-700') ||
    el.className.includes('border-red-200') ||
    el.className.includes('bg-red-');

  const glossaryMatches = findGlossaryEntriesInText(label, 2);

  for (const rule of BUTTON_TOOLTIP_RULES) {
    if (rule.pattern.test(label)) {
      const extraNotes = glossaryMatches
        .filter((g) => !rule.title.toUpperCase().includes(g.term.toUpperCase()) || glossaryMatches.length > 1)
        .map((g) => ({ term: g.term, text: `${g.fullName}：${g.summary}` }));
      return {
        title: rule.title,
        description: rule.description,
        extraNotes: extraNotes.length > 0 ? extraNotes : undefined,
        tone: rule.tone || (isDangerStyle ? 'caution' : 'info'),
      };
    }
  }

  // If button contains any technical acronym/jargon, show its plain-Chinese glossary explanation
  if (glossaryMatches.length > 0) {
    const primary = glossaryMatches[0];
    const rest = glossaryMatches.slice(1).map((g) => ({
      term: g.term,
      text: `${g.fullName}：${g.summary}`,
    }));
    return {
      title: `${primary.term} · ${primary.fullName}`,
      description: primary.summary,
      extraNotes: rest.length > 0 ? rest : undefined,
      tone: isDangerStyle ? 'caution' : 'info',
    };
  }

  // Any remaining danger-styled button gets a clear caution tooltip automatically
  if (isDangerStyle) {
    return {
      title: `注意 · ${label.slice(0, 24)}`,
      description: '此操作属于高危或不可逆变更，执行前请确认影响范围，系统将自动记录审计日志。',
      tone: 'caution',
    };
  }

  return null;
}

export function resolveTooltipForElement(target: EventTarget | null): {
  anchor: HTMLElement;
  tooltip: ResolvedTooltip;
} | null {
  // Note: hovering the `?` icon hits <svg>/<circle>/<path> which are SVGElement (Element, NOT HTMLElement).
  if (!target || typeof (target as Element).closest !== 'function') return null;

  // STRICT UX RULE: Tooltips ONLY open when hovering or focusing an explicit `?` help icon.
  const triggerEl = (target as Element).closest<HTMLElement>('[data-tooltip-trigger="help"]');
  if (!triggerEl) return null;

  const desc = (triggerEl.getAttribute('data-tooltip') || '').trim();
  const title = (triggerEl.getAttribute('data-tooltip-title') || '').trim();
  const tone = triggerEl.getAttribute('data-tooltip-tone') === 'caution' ? 'caution' : 'info';
  const termKey = (triggerEl.getAttribute('data-term') || '').trim();
  const rawTerms = (triggerEl.getAttribute('data-terms') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const explicitEntries = rawTerms
    .map((k) => getGlossaryEntry(k))
    .filter((e): e is GlossaryEntry => Boolean(e));

  if (desc) {
    const extraMap = new Map<string, { term: string; text: string }>();
    for (const g of explicitEntries) {
      extraMap.set(g.term, { term: g.term, text: `${g.fullName}：${g.summary}` });
    }
    if (extraMap.size === 0) {
      const glossaryMatches = findGlossaryEntriesInText(`${title} ${desc}`, 2);
      for (const g of glossaryMatches) {
        if (
          g.term.toUpperCase() !== termKey.toUpperCase() &&
          !desc.includes(g.summary.slice(0, 10)) &&
          !title.toUpperCase().includes(g.term.toUpperCase())
        ) {
          extraMap.set(g.term, { term: g.term, text: `${g.fullName}：${g.summary}` });
        }
      }
    }
    const extraNotes = Array.from(extraMap.values());

    return {
      anchor: triggerEl,
      tooltip: {
        title: title || '说明',
        description: desc,
        extraNotes: extraNotes.length > 0 ? extraNotes : undefined,
        tone,
      },
    };
  }

  if (explicitEntries.length > 0) {
    const primary = explicitEntries[0];
    const rest = explicitEntries.slice(1).map((g) => ({
      term: g.term,
      text: `${g.fullName}：${g.summary}`,
    }));
    return {
      anchor: triggerEl,
      tooltip: {
        title: title || `${primary.term} · ${primary.fullName}`,
        description: primary.summary,
        extraNotes: rest.length > 0 ? rest : undefined,
        tone,
      },
    };
  }

  if (termKey) {
    const entry = getGlossaryEntry(termKey);
    if (entry) {
      return {
        anchor: triggerEl,
        tooltip: {
          title: title || `${entry.term} · ${entry.fullName}`,
          description: entry.summary,
          tone,
        },
      };
    }
  }

  return null;
}
