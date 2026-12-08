import type { KnowledgeRuleScenario } from '../types/domain';

export type ClientDemoSampleType =
  | 'meeting_minutes'
  | 'manual_signal'
  | 'contract_review'
  | 'doc_draft'
  | 'goal_mission';

export interface DemoSamplePreset {
  id: string;
  label: string;
  badge?: string;
  title: string;
  content: string;
  fileName?: string;
  scenario?: KnowledgeRuleScenario;
}

export const QUICK_INDUSTRY_TAGS = [
  '汽配制造',
  '医疗器械',
  '跨境电商',
  '精密半导体',
  '新能源储能',
  '连锁零售',
] as const;

function offsetDate(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function getMeetingMinutesSamples(): DemoSamplePreset[] {
  const today = offsetDate(0);
  const plus3 = offsetDate(3);
  const plus7 = offsetDate(7);
  const plus10 = offsetDate(10);

  return [
    {
      id: 'mm-complete-7',
      label: '完整七要素 · 产研交付周会',
      badge: '多任务直通',
      title: `华东智造大客户业财联调与交付周例会（${today}）`,
      fileName: `产研交付周例会纪要-${today}.md`,
      content: [
        `# 华东智造大客户业财联调与交付周例会`,
        `- 会议时间：${today} 10:00 - 11:00`,
        `- 参会人员：沈明哲、陈墨、赵凯、林致远、吴静、许晴、马骁`,
        `- 关联项目：华东智造大客户 SAP-用友业财一体化协同专项`,
        '',
        '## 会议决议与行动项',
        `1. 【P0】完成工业 PDA 弱网图片压缩与断点续传上线`,
        `   - 责任人：陈墨（牵头）、赵凯（开发执行）`,
        `   - 起止时间：${today} 至 ${plus3}`,
        `   - 目标：解决华南制造基地车间弱网区 6MB 现场原图上传超时问题，将单图压缩至 400KB 以内并支持自动断点续传。`,
        `   - 验收标准：华南基地连续 48 小时现场拍照回传成功率 ≥ 99.5%，测试工程师孙悦与运维马骁双签验收。`,
        '',
        `2. 【P1】输出华东 3 家头部客户 12 月 SAP-用友应收对账差异预检清单`,
        `   - 责任人：吴静（牵头）、宋雪（执行）`,
        `   - 起止时间：${today} 至 ${plus7}`,
        `   - 目标：提前识别跨月在途发票与折让单映射口径差异，避免月结关账延期。`,
        `   - 验收标准：全部差异定位至源单据号，输出合规核销明细表并提请沈明哲终审签批。`,
      ].join('\n'),
    },
    {
      id: 'mm-missing-gate',
      label: '缺项拦截演示 · 高管临时会',
      badge: '七要素门禁',
      title: `华南大客户等保三级复测与接口安全沟通纪要（${today}）`,
      fileName: `等保复测缺项测试纪要-${today}.md`,
      content: [
        `# 华南大客户等保三级复测临时沟通纪要`,
        `- 会议时间：${today} 14:30`,
        `- 会议来源：企业微信语音转文字`,
        '',
        '## 讨论记录',
        '客户信息安全部刚打来电话，希望我们尽快补做一次等保三级接口渗透测试，并同步提供近 6 个月审计日志只追加留存证明材料，以便他们内部合规过审。',
        '大家一致认为这件事很重要，但会上还没有敲定具体由谁牵头、明确的截止时间、优先级和验收标准，先记下来让中枢拦截并退回补全。',
      ].join('\n'),
    },
    {
      id: 'mm-solar-pv',
      label: '工商业光伏 · 运维与EPC例会',
      badge: '行业样板',
      title: `华东工商业分布式光伏 PR 能效与 EPC 结算例会（${today}）`,
      fileName: `工商业光伏运维例会纪要-${today}.md`,
      content: [
        `# 华东工商业分布式光伏 PR 能效与 EPC 结算例会`,
        `- 会议时间：${today} 09:30 - 10:30`,
        `- 参会人员：沈明哲、林致远、陈墨、许晴、马骁、吴静、唐宁`,
        `- 关联项目：华东工商业分布式屋顶集群运维与 PR 能效保卫专项`,
        '',
        '## 会议决议',
        `1. 【P0】华东 3 号彩钢瓦屋顶 4 路低效逆变器组串消缺与热斑复检`,
        `   - 责任人：许晴（负责）、马骁（现场执行）`,
        `   - 起止时间：${today} 至 ${plus3}`,
        `   - 目标：严守 HSE 高空作业许可红线，完成 2 块热斑组件更换与 MC4 接头紧固，将屋顶 PR 从 73.1% 恢复至 82.8% 以上。`,
        `   - 验收标准：HSE 高空作业票 100% 留痕，工业 PDA 回传红外复检照片且连续 3 日 PR ≥ 82.5%。`,
        '',
        `2. 【P1】苏州工业园区 18MW 厂房 TPO 屋面荷载复核与 PPA 报价`,
        `   - 责任人：周明（负责）、唐宁（执行）`,
        `   - 起止时间：${today} 至 ${plus10}`,
        `   - 目标：完成 16 万平米 TPO 单层防水屋面结构荷载复核、免穿孔防水夹具方案及 20 年期 PPA 电价测算。`,
        `   - 验收标准：输出结构院盖章荷载复核意见及 IRR ≥ 11.5% 的 PPA 报价包，提请投委会评审。`,
      ].join('\n'),
    },
    {
      id: 'mm-sla-emergency',
      label: '大客户 SLA 紧急复盘会',
      badge: '风控闭环',
      title: `重点客户接口超时故障应急复盘会（${today}）`,
      fileName: `重点客户SLA应急复盘纪要-${today}.md`,
      content: [
        `# 重点客户接口超时故障应急复盘会`,
        `- 会议时间：${today} 16:00`,
        `- 参会人员：陈墨、赵凯、孙悦、许晴、周明`,
        '',
        '## 复盘结论与整改任务',
        `1. 【P0】为 SAP-用友同步网关增加幂等重试与限流熔断保护`,
        `   - 责任人：陈墨（负责）、赵凯（执行）`,
        `   - 起止时间：${today} 至 ${plus3}`,
        `   - 目标：消除高峰期批量回写导致的连接池耗尽与超时报警，保障大客户 SLA ≥ 99.9%。`,
        `   - 验收标准：压测 500 TPS 连续运行 2 小时零脏数据、零超时报错，孙悦输出回归压测报告。`,
      ].join('\n'),
    },
  ];
}

export function getManualSignalSamples(): DemoSamplePreset[] {
  const plus5 = offsetDate(5);
  return [
    {
      id: 'sig-customer-urgent',
      label: '大客户加急交付诉求',
      title: '华东重点客户要求提前开放对账明细导出与电子回单接口',
      content: `客户财务总监今日通过企微反馈，希望在 ${plus5} 月结前上线 SAP-用友对账明细一键导出与电子回单核验能力，否则可能顺延 Q4 续费签单。建议研发负责人陈墨评估工作量并安排排期。`,
    },
    {
      id: 'sig-finance-diff',
      label: '财务对账差异预警',
      title: '11 月份 2 笔大客户应收单在 SAP 与用友间存在 ¥42.8 万差异',
      content: '结算专员宋雪在核对月度台账时发现 2 笔折让冲红单未触发用友回写，导致应收余额虚高 ¥42.8 万。需在 3 个工作日内完成源单据号溯源、脚本修复及财务经理吴静复核。',
    },
    {
      id: 'sig-security-audit',
      label: '等保合规整改通知',
      title: '年度等保三级复测要求补充外部连接器 Webhook 验签审计说明',
      content: '信息安全合规组提醒：所有外部 OA/ERP 回调入口必须开启严格签名验证并保留只追加审计记录，请在 5 个工作日内输出自查报告并完成全量连接器配置复核。',
    },
  ];
}

export function getContractReviewSamples(): DemoSamplePreset[] {
  return [
    {
      id: 'cr-procurement-risk',
      label: '高风险采购框架合同',
      badge: '含付款/违约风险',
      scenario: '采购合同',
      title: '2026 年度核心工业网关设备采购框架协议（草案）',
      fileName: '高风险采购框架协议-样例.md',
      content: [
        '第一条 合同标的与价款',
        '甲方（我司）向乙方采购工业物联网网关设备 800 台，含税总价人民币 480 万元。',
        '',
        '第二条 付款方式',
        '合同签订后 3 个工作日内，甲方须一次性支付合同总价的 70%（即 336 万元）作为预付款，乙方无需提供预付款保函；设备发运前甲方支付剩余 30%，不设质保金留存条款。',
        '',
        '第三条 交付与验收',
        '乙方将货物送达甲方仓库即视为验收合格。甲方对产品外观或性能有异议的，须在收货后 24 小时内书面提出，逾期视为完全认可且不得追责。',
        '',
        '第四条 违约责任与争议解决',
        '若甲方逾期付款，每逾期一日按合同总额的 1% 支付违约金且无上限；乙方逾期交货或产品存在质量缺陷的，最高赔偿额不超过当批次货款的 5%，且乙方不承担任何间接损失或停产损失赔偿。',
      ].join('\n'),
    },
    {
      id: 'cr-epc-subcontract',
      label: 'EPC 工程分包合同',
      badge: '光伏/工程场景',
      scenario: 'EPC工程合同',
      title: '华东 18MW 工商业屋顶分布式光伏 EPC 总包协议（送审稿）',
      fileName: 'EPC总包协议-送审样例.md',
      content: [
        '第一条 工程范围与工期',
        '承包方负责 18MW 厂房彩钢瓦/TPO 屋顶光伏组件安装、逆变器并网及升压接入工程，总工期 90 日历天。',
        '',
        '第二条 进度款结算',
        '组件进场即支付合同总价 60%，未约定到货 EL 隐裂抽检合格率门槛；竣工初验即支付至 98%，仅留 2% 质保金。',
        '',
        '第三条 HSE 安全与屋面防水责任',
        '高空作业安全管理由现场施工班组自行负责，发包方不参与许可审批；屋面防水质保期为 1 年（低于行业常规 5 年标准），因夹具打孔导致的业主厂房渗漏由双方协商分摊。',
        '',
        '第四条 发电量性能保证',
        '本协议未明确约定并网后首年系统综合效率 PR 考核下限及未达标违约扣款公式。',
      ].join('\n'),
    },
    {
      id: 'cr-tender-check',
      label: '招标文件关键废标项核查',
      badge: '招投标场景',
      scenario: '招标文件核查',
      title: '某大型制造集团业财一体化平台公开招标文件（摘录）',
      fileName: '招标文件核查-样例.md',
      content: [
        '一、投标人资格要求（★为实质性条款，任一不满足将直接废标）',
        '★1. 投标人须具备有效期内的 ISO27001 信息安全管理体系认证及三级等保测评服务或合作证明。',
        '★2. 近三年内须具有至少 2 个单项合同金额不低于 300 万元的 SAP/用友 ERP 集成类成功案例（需附合同首页、金额页、盖章页及验收单）。',
        '★3. 投标保证金人民币 50 万元，须在开标前 48 小时从投标人基本户汇入指定账户。',
        '二、交付与驻场要求',
        '中标方须在合同签订后 7 日内派驻不少于 6 名全职高级工程师现场开发，项目上线后免费运维期不少于 36 个月，否则招标人有权扣除全部履约保证金。',
      ].join('\n'),
    },
  ];
}

export function getDocDraftSamples(): DemoSamplePreset[] {
  return [
    {
      id: 'draft-bid-response',
      label: '投标资质与业绩响应函',
      title: '华东智能制造集团 ERP-AI 任务中枢项目投标资质响应函',
      content: '请严格基于企业现行家底与业绩档案卡起草投标资质响应函：重点突出我司近三年 SAP/用友业财一体化集成业绩、企业微信与腾讯会议协同能力及等保合规保障；凡档案中未登记的证书编号或合同金额须显式标注「待人工补填」，严禁编造。',
    },
    {
      id: 'draft-sla-plan',
      label: '大客户 SLA 保障与运维方案',
      title: '华东重点客户 Q4 业财系统 SLA 99.9% 保障与应急响应方案',
      content: '面向客户信息部与财务部负责人，起草一份季度 SLA 保障方案：涵盖 7×24 监控预警、工业 PDA 弱网回传优化、SAP/用友对账异常自动补偿机制及月度复盘沟通节奏，数据指标严格引用系统现行台账。',
    },
    {
      id: 'draft-epc-report',
      label: 'EPC 与光伏资产阶段汇报',
      title: 'Q4 宁夏 100MW 并网与华东 800MW 屋顶集群运营阶段汇报',
      content: '面向总裁办与投委会起草季度阶段汇报底稿：梳理宁夏 100MW 升压站倒送电进展、N 型组件集采与 6 家 EPC 结算对账情况、华东屋顶集群 PR 能效治理及下阶段风险缓释举措。',
    },
  ];
}

export function downloadTextSampleFile(filename: string, content: string): void {
  const safeName = filename.trim() || 'demo-sample.md';
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
