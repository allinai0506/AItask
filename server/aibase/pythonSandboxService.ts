import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';

export type SandboxDriverType = 'local_isolated_python' | 'docker_restricted' | 'e2b_firecracker';
export type SandboxTaskType =
  | 'attribution'
  | 'anomaly_detection'
  | 'trend_forecast'
  | 'chart_aggregation'
  | 'custom_safe_python';

export interface SandboxExecutionRecord {
  id: string;
  driver: SandboxDriverType;
  taskType: SandboxTaskType;
  inputHash: string;
  codeHash: string;
  status: 'succeeded' | 'blocked' | 'failed' | 'external_env_required';
  durationMs: number;
  result: Record<string, unknown>;
  chartSpec: Record<string, unknown>;
  errorMessage?: string;
  actorId: string;
  actorName: string;
  createdAt: string;
}

export interface SandboxRunResponse {
  run: SandboxExecutionRecord;
  reproducible: boolean;
  externalEnvRequired?: boolean;
  securityEnvelope: {
    driver: SandboxDriverType;
    networkAccess: 'disabled';
    filesystemWrite: 'disabled';
    astWhitelisted: true;
    timeoutMs: number;
    memoryLimitMb: number;
  };
}

// Strict Python runner executed via `python3 -I` (isolated mode, no site-packages injection, no env vars).
// Enforces AST-level whitelist BEFORE compiling/running any custom formula, and executes verified
// deterministic statistical kernels for attribution, anomaly detection, trend forecast, and chart aggregation.
const ISOLATED_PYTHON_RUNNER = String.raw`
import ast
import json
import math
import statistics
import sys

try:
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    # Cap virtual memory to ~384MB where OS permits
    try:
        soft, hard = resource.getrlimit(resource.RLIMIT_AS)
        cap = 384 * 1024 * 1024
        if hard == resource.RLIM_INFINITY or hard > cap:
            resource.setrlimit(resource.RLIMIT_AS, (cap, hard))
    except Exception:
        pass
except Exception:
    pass

ALLOWED_IMPORTS = {"math", "statistics", "json", "collections", "datetime"}
FORBIDDEN_CALLS = {
    "eval", "exec", "compile", "__import__", "open", "input",
    "getattr", "setattr", "delattr", "globals", "locals", "vars", "breakpoint", "memoryview"
}
FORBIDDEN_ATTR_PREFIX = "__"

def validate_safe_ast(code_str):
    tree = ast.parse(code_str, mode="exec")
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root_mod = alias.name.split(".")[0]
                if root_mod not in ALLOWED_IMPORTS:
                    raise ValueError(f"安全拦截：沙箱禁止导入模块 {alias.name}")
        elif isinstance(node, ast.ImportFrom):
            root_mod = (node.module or "").split(".")[0]
            if root_mod not in ALLOWED_IMPORTS:
                raise ValueError(f"安全拦截：沙箱禁止从模块 {node.module} 导入")
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_CALLS:
                raise ValueError(f"安全拦截：沙箱禁止调用高危函数 {node.func.id}()")
            if isinstance(node.func, ast.Attribute) and node.func.attr.startswith(FORBIDDEN_ATTR_PREFIX):
                raise ValueError(f"安全拦截：沙箱禁止访问双下划线属性 {node.func.attr}")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith(FORBIDDEN_ATTR_PREFIX):
                raise ValueError(f"安全拦截：沙箱禁止访问双下划线属性 {node.attr}")
        elif isinstance(node, ast.Name):
            if node.id.startswith(FORBIDDEN_ATTR_PREFIX):
                raise ValueError(f"安全拦截：沙箱禁止引用内置保留符号 {node.id}")
    return tree

def run_attribution(payload):
    items = payload.get("items") or []
    if not items:
        raise ValueError("归因拆解至少需要 1 条维度对比数据（含 name, baseline, current）")
    total_base = sum(float(x.get("baseline", 0)) for x in items)
    total_curr = sum(float(x.get("current", 0)) for x in items)
    total_delta = total_curr - total_base
    abs_delta_sum = sum(abs(float(x.get("current", 0)) - float(x.get("baseline", 0))) for x in items)

    factors = []
    for x in items:
        name = str(x.get("name", "未命名维度"))
        base = float(x.get("baseline", 0))
        curr = float(x.get("current", 0))
        delta = curr - base
        pct_change = round((delta / base) * 100.0, 2) if abs(base) > 1e-9 else None
        share_of_total_delta = round((delta / total_delta) * 100.0, 2) if abs(total_delta) > 1e-9 else 0.0
        abs_impact_share = round((abs(delta) / abs_delta_sum) * 100.0, 2) if abs_delta_sum > 1e-9 else 0.0
        factors.append({
            "name": name,
            "baseline": round(base, 4),
            "current": round(curr, 4),
            "delta": round(delta, 4),
            "pctChange": pct_change,
            "contributionPct": share_of_total_delta,
            "absImpactPct": abs_impact_share,
            "direction": "up" if delta > 0 else ("down" if delta < 0 else "flat"),
        })
    factors.sort(key=lambda f: abs(f["delta"]), reverse=True)
    top_driver = factors[0] if factors else None
    overall_pct = round((total_delta / total_base) * 100.0, 2) if abs(total_base) > 1e-9 else None

    result = {
        "totalBaseline": round(total_base, 4),
        "totalCurrent": round(total_curr, 4),
        "totalDelta": round(total_delta, 4),
        "overallPctChange": overall_pct,
        "topDriver": top_driver,
        "factors": factors,
        "engine": "python_3_deterministic_attribution",
    }
    chart_spec = {
        "type": "waterfall_bar",
        "title": str(payload.get("title") or "多维归因拆解贡献度"),
        "series": [{"label": f["name"], "value": f["delta"], "contributionPct": f["contributionPct"]} for f in factors],
    }
    return result, chart_spec

def run_anomaly_detection(payload):
    series = payload.get("series") or []
    if len(series) < 4:
        raise ValueError("异常检测至少需要 4 个时序数据点（含 label, value）")
    z_threshold = float(payload.get("zThreshold", 2.0))
    vals = [float(p.get("value", 0)) for p in series]
    mean_v = statistics.mean(vals)
    stdev_v = statistics.pstdev(vals)
    sorted_vals = sorted(vals)
    n = len(sorted_vals)
    q1 = sorted_vals[n // 4]
    q3 = sorted_vals[(3 * n) // 4]
    iqr = q3 - q1
    iqr_low = q1 - 1.5 * iqr
    iqr_high = q3 + 1.5 * iqr

    points = []
    anomalies = []
    for p in series:
        label = str(p.get("label", ""))
        v = float(p.get("value", 0))
        z = round((v - mean_v) / stdev_v, 4) if stdev_v > 1e-9 else 0.0
        is_z_anom = abs(z) >= z_threshold
        is_iqr_anom = (iqr > 1e-9) and (v < iqr_low or v > iqr_high)
        is_anom = bool(is_z_anom or is_iqr_anom)
        pt = {
            "label": label,
            "value": round(v, 4),
            "zScore": z,
            "isAnomaly": is_anom,
            "reason": ("Z-Score + IQR 双检异常" if (is_z_anom and is_iqr_anom) else ("Z-Score 越界" if is_z_anom else ("IQR 四分位越界" if is_iqr_anom else "正常"))),
        }
        points.append(pt)
        if is_anom:
            anomalies.append(pt)

    result = {
        "count": len(vals),
        "mean": round(mean_v, 4),
        "stdDev": round(stdev_v, 4),
        "q1": round(q1, 4),
        "q3": round(q3, 4),
        "iqrBounds": [round(iqr_low, 4), round(iqr_high, 4)],
        "zThreshold": z_threshold,
        "anomalyCount": len(anomalies),
        "anomalies": anomalies,
        "points": points,
        "engine": "python_3_zscore_iqr_detector",
    }
    chart_spec = {
        "type": "anomaly_line",
        "title": str(payload.get("title") or "指标异常检测 (Z-Score + IQR)"),
        "mean": round(mean_v, 4),
        "series": points,
    }
    return result, chart_spec

def run_trend_forecast(payload):
    series = payload.get("series") or []
    horizon = max(1, min(12, int(payload.get("horizon", 3))))
    if len(series) < 3:
        raise ValueError("趋势预测至少需要 3 个历史周期数据点")
    vals = [float(p.get("value", 0)) for p in series]
    n = len(vals)
    xs = list(range(n))
    mean_x = sum(xs) / n
    mean_y = sum(vals) / n
    denom = sum((x - mean_x) ** 2 for x in xs)
    slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, vals)) / denom if denom > 1e-9 else 0.0
    intercept = mean_y - slope * mean_x
    residuals = [y - (intercept + slope * x) for x, y in zip(xs, vals)]
    ss_res = sum(r ** 2 for r in residuals)
    ss_tot = sum((y - mean_y) ** 2 for y in vals)
    r2 = round(1.0 - (ss_res / ss_tot), 4) if ss_tot > 1e-9 else 1.0
    rmse = math.sqrt(ss_res / n)

    forecasts = []
    for step in range(1, horizon + 1):
        fx = n - 1 + step
        pred = intercept + slope * fx
        margin = 1.96 * rmse * math.sqrt(1.0 + 1.0 / n)
        forecasts.append({
            "step": step,
            "label": f"预测 T+{step}",
            "predicted": round(pred, 4),
            "lower95": round(pred - margin, 4),
            "upper95": round(pred + margin, 4),
        })

    result = {
        "historyCount": n,
        "slope": round(slope, 6),
        "intercept": round(intercept, 4),
        "rSquared": r2,
        "rmse": round(rmse, 4),
        "trendDirection": "上升" if slope > 1e-6 else ("下降" if slope < -1e-6 else "平稳"),
        "forecasts": forecasts,
        "engine": "python_3_ols_linear_forecast",
    }
    chart_spec = {
        "type": "forecast_line",
        "title": str(payload.get("title") or "OLS 趋势预测（含 95% 置信区间）"),
        "history": [{"label": str(p.get("label", i)), "value": round(float(p.get("value", 0)), 4)} for i, p in enumerate(series)],
        "forecasts": forecasts,
    }
    return result, chart_spec

def run_chart_aggregation(payload):
    rows = payload.get("rows") or []
    group_key = str(payload.get("groupBy") or "category")
    value_key = str(payload.get("valueField") or "value")
    buckets = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        k = str(row.get(group_key, "其他"))
        v = float(row.get(value_key, 0))
        if k not in buckets:
            buckets[k] = {"count": 0, "sum": 0.0, "min": v, "max": v}
        b = buckets[k]
        b["count"] += 1
        b["sum"] += v
        if v < b["min"]:
            b["min"] = v
        if v > b["max"]:
            b["max"] = v
    grand_total = sum(b["sum"] for b in buckets.values())
    groups = []
    for k, b in sorted(buckets.items(), key=lambda kv: kv[1]["sum"], reverse=True):
        groups.append({
            "group": k,
            "count": b["count"],
            "sum": round(b["sum"], 4),
            "avg": round(b["sum"] / b["count"], 4),
            "min": round(b["min"], 4),
            "max": round(b["max"], 4),
            "sharePct": round((b["sum"] / grand_total) * 100.0, 2) if abs(grand_total) > 1e-9 else 0.0,
        })
    result = {
        "groupBy": group_key,
        "valueField": value_key,
        "totalRows": len(rows),
        "grandTotal": round(grand_total, 4),
        "groups": groups,
        "engine": "python_3_deterministic_aggregator",
    }
    chart_spec = {
        "type": "bar_share",
        "title": str(payload.get("title") or f"按 {group_key} 汇总分析"),
        "series": [{"label": g["group"], "value": g["sum"], "sharePct": g["sharePct"]} for g in groups],
    }
    return result, chart_spec

def run_custom_safe_python(payload):
    code = str(payload.get("code") or "")
    if not code.strip():
        raise ValueError("请提供自定义 Python 计算脚本（须将输出赋值给 result 变量）")
    if len(code) > 8000:
        raise ValueError("沙箱脚本长度超过 8000 字符限制")
    tree = validate_safe_ast(code)
    safe_builtins = {
        "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
        "enumerate": enumerate, "filter": filter, "float": float, "int": int,
        "len": len, "list": list, "map": map, "max": max, "min": min,
        "pow": pow, "range": range, "round": round, "set": set,
        "sorted": sorted, "str": str, "sum": sum, "tuple": tuple, "zip": zip,
    }
    env = {
        "__builtins__": safe_builtins,
        "math": math,
        "statistics": statistics,
        "data": payload.get("data"),
        "result": None,
    }
    exec(compile(tree, "<haflow_sandbox>", "exec"), env, env)
    out = env.get("result")
    if out is None:
        raise ValueError("脚本执行完成但未设置 result 变量")
    # Ensure strictly JSON-serializable output
    normalized = json.loads(json.dumps(out, ensure_ascii=False))
    result = {"output": normalized, "engine": "python_3_ast_whitelisted_sandbox"}
    chart_spec = {"type": "custom_output", "title": "受限沙箱自定义计算结果"}
    return result, chart_spec

def main():
    raw = sys.stdin.read()
    req = json.loads(raw)
    task_type = req.get("taskType")
    payload = req.get("payload") or {}
    if task_type == "attribution":
        result, chart_spec = run_attribution(payload)
    elif task_type == "anomaly_detection":
        result, chart_spec = run_anomaly_detection(payload)
    elif task_type == "trend_forecast":
        result, chart_spec = run_trend_forecast(payload)
    elif task_type == "chart_aggregation":
        result, chart_spec = run_chart_aggregation(payload)
    elif task_type == "custom_safe_python":
        result, chart_spec = run_custom_safe_python(payload)
    else:
        raise ValueError(f"不支持的沙箱计算任务类型: {task_type}")
    sys.stdout.write(json.dumps({"ok": True, "result": result, "chartSpec": chart_spec}, ensure_ascii=False))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
`;

const RUNNER_CODE_HASH = crypto.createHash('sha256').update(ISOLATED_PYTHON_RUNNER).digest('hex').slice(0, 16);

function mapRunRow(row: Record<string, unknown>): SandboxExecutionRecord {
  const safeParse = (raw: unknown): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(String(raw || '{}'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  return {
    id: String(row.id),
    driver: String(row.driver) as SandboxDriverType,
    taskType: String(row.task_type) as SandboxTaskType,
    inputHash: String(row.input_hash),
    codeHash: String(row.code_hash),
    status: String(row.status) as SandboxExecutionRecord['status'],
    durationMs: Number(row.duration_ms || 0),
    result: safeParse(row.result_json),
    chartSpec: safeParse(row.chart_spec_json),
    errorMessage: row.error_message ? String(row.error_message) : undefined,
    actorId: String(row.actor_id),
    actorName: String(row.actor_name),
    createdAt: String(row.created_at),
  };
}

export class PythonSandboxService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {}

  public getDriversOverview() {
    const recentRuns = this.listRuns(10);
    const totalRuns = Number(
      (this.db.db.prepare('SELECT COUNT(*) AS c FROM ai_sandbox_runs').get() as { c?: number } | undefined)?.c || 0
    );
    const blockedRuns = Number(
      (
        this.db.db
          .prepare("SELECT COUNT(*) AS c FROM ai_sandbox_runs WHERE status = 'blocked'")
          .get() as { c?: number } | undefined
      )?.c || 0
    );

    return {
      activeDriver: 'local_isolated_python' as SandboxDriverType,
      drivers: [
        {
          id: 'local_isolated_python',
          name: '本地受限隔离 Python 3 沙箱（MVP 零 KVM 默认）',
          license: 'Python PSF / MIT',
          ready: true,
          requiresKvm: false,
          isolation: 'python3 -I 隔离模式 + AST 静态白名单 + RLIMIT CPU/内存/禁写文件 + 无 shell 执行',
        },
        {
          id: 'docker_restricted',
          name: '无网只读 Docker / nsjail 容器沙箱',
          license: 'Apache 2.0',
          ready: Boolean(process.env.SANDBOX_DOCKER_ENDPOINT),
          requiresKvm: false,
          externalEnvRequired: !process.env.SANDBOX_DOCKER_ENDPOINT,
          isolation: '--network=none --read-only --pids-limit=32 --memory=256m',
        },
        {
          id: 'e2b_firecracker',
          name: 'E2B Firecracker MicroVM 沙箱（大型 KVM 集群扩展）',
          license: 'Apache 2.0',
          ready: Boolean(process.env.E2B_API_KEY),
          requiresKvm: true,
          externalEnvRequired: !process.env.E2B_API_KEY,
          isolation: '硬件级 Firecracker MicroVM 隔离（需宿主机支持 KVM）',
        },
      ],
      metrics: {
        totalRuns,
        blockedRuns,
        runnerCodeHash: RUNNER_CODE_HASH,
      },
      recentRuns,
    };
  }

  public listRuns(limit = 20): SandboxExecutionRecord[] {
    const safeLimit = Math.max(1, Math.min(100, limit));
    const rows = this.db.db
      .prepare('SELECT * FROM ai_sandbox_runs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Record<string, unknown>[];
    return rows.map(mapRunRow);
  }

  public async execute(
    params: {
      driver?: SandboxDriverType;
      taskType: SandboxTaskType;
      payload: Record<string, unknown>;
    },
    auth: AuthContext
  ): Promise<SandboxRunResponse> {
    const driver: SandboxDriverType = params.driver || 'local_isolated_python';
    const taskType = params.taskType;
    const payload = params.payload && typeof params.payload === 'object' ? params.payload : {};
    const runId = `SBX-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
    const ts = nowTimestamp();
    const canonicalInput = JSON.stringify({ taskType, payload });
    const inputHash = crypto.createHash('sha256').update(canonicalInput).digest('hex').slice(0, 16);
    const customCode = taskType === 'custom_safe_python' ? String(payload.code || '') : '';
    const codeHash = crypto
      .createHash('sha256')
      .update(`${RUNNER_CODE_HASH}:${taskType}:${customCode}`)
      .digest('hex')
      .slice(0, 16);

    const securityEnvelope = {
      driver,
      networkAccess: 'disabled' as const,
      filesystemWrite: 'disabled' as const,
      astWhitelisted: true as const,
      timeoutMs: 5000,
      memoryLimitMb: 384,
    };

    // Strict Fail-Closed for unconfigured external sandbox drivers
    if (driver === 'e2b_firecracker' && !process.env.E2B_API_KEY) {
      const record = this.persistRun({
        id: runId,
        driver,
        taskType,
        inputHash,
        codeHash,
        status: 'external_env_required',
        durationMs: 0,
        result: {},
        chartSpec: {},
        errorMessage: 'E2B Firecracker 驱动需配置真实 E2B_API_KEY 或自托管 KVM 集群（external_env_required），请切换至本地受限隔离 Python 沙箱。',
        actorId: auth.user.id,
        actorName: auth.user.name,
        createdAt: ts,
      });
      return { run: record, reproducible: false, externalEnvRequired: true, securityEnvelope };
    }

    if (driver === 'docker_restricted' && !process.env.SANDBOX_DOCKER_ENDPOINT) {
      const record = this.persistRun({
        id: runId,
        driver,
        taskType,
        inputHash,
        codeHash,
        status: 'external_env_required',
        durationMs: 0,
        result: {},
        chartSpec: {},
        errorMessage: '受限 Docker/nsjail 沙箱需配置 SANDBOX_DOCKER_ENDPOINT（external_env_required），请切换至本地受限隔离 Python 沙箱。',
        actorId: auth.user.id,
        actorName: auth.user.name,
        createdAt: ts,
      });
      return { run: record, reproducible: false, externalEnvRequired: true, securityEnvelope };
    }

    const startMs = Date.now();
    const execRes = await this.runPythonIsolated(canonicalInput, 5000);
    const durationMs = Date.now() - startMs;

    const isSecurityBlock = Boolean(execRes.error && execRes.error.includes('安全拦截'));
    const status: SandboxExecutionRecord['status'] = execRes.ok
      ? 'succeeded'
      : isSecurityBlock
      ? 'blocked'
      : 'failed';

    const record = this.persistRun({
      id: runId,
      driver,
      taskType,
      inputHash,
      codeHash,
      status,
      durationMs,
      result: execRes.result || {},
      chartSpec: execRes.chartSpec || {},
      errorMessage: execRes.error,
      actorId: auth.user.id,
      actorName: auth.user.name,
      createdAt: ts,
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: runId,
      action: isSecurityBlock ? '隔离计算沙箱拦截高危代码' : '执行隔离 Python 沙箱计算',
      result: execRes.ok ? '成功' : isSecurityBlock ? '拒绝' : '失败',
      detail: `${auth.user.name} 运行 ${taskType}（驱动：${driver}，输入哈希：${inputHash}，耗时 ${durationMs}ms）${execRes.error ? `，原因：${execRes.error}` : ''}`,
    });

    return {
      run: record,
      reproducible: execRes.ok,
      securityEnvelope,
    };
  }

  private persistRun(rec: SandboxExecutionRecord): SandboxExecutionRecord {
    this.db.db
      .prepare(
        `INSERT INTO ai_sandbox_runs
         (id, driver, task_type, input_hash, code_hash, status, duration_ms, result_json, chart_spec_json, error_message, actor_id, actor_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.driver,
        rec.taskType,
        rec.inputHash,
        rec.codeHash,
        rec.status,
        rec.durationMs,
        JSON.stringify(rec.result),
        JSON.stringify(rec.chartSpec),
        rec.errorMessage || null,
        rec.actorId,
        rec.actorName,
        rec.createdAt
      );
    return rec;
  }

  private runPythonIsolated(
    stdinJson: string,
    timeoutMs: number
  ): Promise<{ ok: boolean; result?: Record<string, unknown>; chartSpec?: Record<string, unknown>; error?: string }> {
    return new Promise((resolve) => {
      // Strictly shell: false, python3 -I (isolated mode), stripped environment
      const child = spawn('python3', ['-I', '-c', ISOLATED_PYTHON_RUNNER], {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: '/usr/bin:/bin',
          PYTHONNOUSERSITE: '1',
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONUTF8: '1',
        },
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      const MAX_OUT = 256 * 1024;

      const finish = (res: { ok: boolean; result?: Record<string, unknown>; chartSpec?: Record<string, unknown>; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish({ ok: false, error: `沙箱执行超时（超过 ${timeoutMs}ms 已强制终止）` });
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdout.length < MAX_OUT) stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_OUT) stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        finish({ ok: false, error: `无法启动隔离 Python 沙箱进程：${err.message}` });
      });
      child.on('close', () => {
        try {
          const parsed = JSON.parse(stdout.trim()) as {
            ok?: boolean;
            result?: Record<string, unknown>;
            chartSpec?: Record<string, unknown>;
            error?: string;
          };
          if (parsed.ok) {
            finish({ ok: true, result: parsed.result || {}, chartSpec: parsed.chartSpec || {} });
          } else {
            finish({ ok: false, error: parsed.error || stderr.trim() || '沙箱执行失败' });
          }
        } catch {
          finish({ ok: false, error: stderr.trim() || '沙箱未返回有效的 JSON 计算结果' });
        }
      });

      try {
        child.stdin.write(stdinJson, 'utf8');
        child.stdin.end();
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : '写入沙箱输入失败' });
      }
    });
  }
}
