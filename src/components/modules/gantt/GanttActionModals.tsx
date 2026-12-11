import { AlertTriangle, ArrowRight, CalendarClock, GitBranch, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TaskDependency, WorkItem } from '../../../types/domain';
import { NativeDialog } from '../../shared/NativeDialog';
import { btnDanger, btnPrimary, btnSecondary, inputCls } from '../../shared/ui';
import { CascadeShiftItem } from './ganttUtils';

export interface PendingCascadeRequest {
  rootItem: WorkItem;
  originalStart: string;
  originalDue: string;
  nextStart: string;
  nextDue: string;
  deltaDueDays: number;
  downstream: CascadeShiftItem[];
}

export function CascadeShiftDialog({
  request,
  busy,
  onClose,
  onConfirm,
}: {
  request: PendingCascadeRequest | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (selectedDownstreamIds: string[]) => Promise<void>;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!request) {
      setSelectedIds(new Set());
      return;
    }
    // Pre-select all downstream tasks so users can one-click cascade or uncheck exceptions
    setSelectedIds(new Set(request.downstream.map((d) => d.workItem.id)));
  }, [request]);

  if (!request) return null;

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allChecked = selectedIds.size === request.downstream.length;

  return (
    <NativeDialog
      open={Boolean(request)}
      onClose={busy ? () => {} : onClose}
      title="确认排期调整与下游任务联动顺延"
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        {/* Root Task Shift Summary */}
        <div className="p-3.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#0D306F]">
            <CalendarClock className="w-4 h-4 text-[#21569E]" />
            <span>当前拖拽调整的任务</span>
          </div>
          <div className="text-sm font-semibold text-[#0F2544]">{request.rootItem.title}</div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#465B78] tabular-nums">
            <span>
              原排期：{request.originalStart ? `${request.originalStart} ~ ` : ''}
              {request.originalDue}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-[#21569E]" />
            <span className="font-semibold text-[#21569E]">
              新排期：{request.nextStart ? `${request.nextStart} ~ ` : ''}
              {request.nextDue}（延后 +{request.deltaDueDays} 天）
            </span>
          </div>
        </div>

        {/* Downstream Cascade Checklist */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F2544]">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
              <span>检测到 {request.downstream.length} 项下游阻塞关联任务，是否同步顺延 +{request.deltaDueDays} 天？</span>
            </div>
            <button
              type="button"
              onClick={() =>
                setSelectedIds(
                  allChecked ? new Set() : new Set(request.downstream.map((d) => d.workItem.id))
                )
              }
              className="text-xs text-[#21569E] hover:underline cursor-pointer shrink-0"
            >
              {allChecked ? '取消全选' : '全选'}
            </button>
          </div>

          <div className="divide-y divide-[#EEF4FB] border border-[#DCE5F2] rounded-lg max-h-[260px] overflow-y-auto">
            {request.downstream.map((d) => {
              const checked = selectedIds.has(d.workItem.id);
              return (
                <label
                  key={d.workItem.id}
                  className="flex items-start gap-2.5 px-3.5 py-2.5 bg-white hover:bg-[#F8FAFD] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleId(d.workItem.id)}
                    className="mt-0.5 rounded border-[#B8D0EC] text-[#21569E] focus:ring-[#21569E]"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-[#0F2544] truncate">{d.workItem.title}</span>
                      {d.collidesWithUpstream && (
                        <span className="text-[11px] font-medium text-rose-600 shrink-0">排期冲突</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#697D9B] tabular-nums">
                      <span>
                        {d.originalStart ? `${d.originalStart} ~ ` : '截止 '}
                        {d.originalDue}
                      </span>
                      <ArrowRight className="w-3 h-3 text-[#697D9B]" />
                      <span className={checked ? 'text-[#21569E] font-medium' : 'line-through'}>
                        {d.nextStart ? `${d.nextStart} ~ ` : '截止 '}
                        {d.nextDue}
                      </span>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#E8EFF8]">
          <button type="button" disabled={busy} onClick={onClose} className={btnSecondary}>
            取消调期
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm([])}
            className={btnSecondary}
          >
            仅保存当前任务
          </button>
          <button
            type="button"
            disabled={busy || selectedIds.size === 0}
            onClick={() => void onConfirm(Array.from(selectedIds))}
            className={btnPrimary}
          >
            {busy ? '正在写入排期...' : `同步顺延所选下游 (${selectedIds.size} 项)`}
          </button>
        </div>
      </div>
    </NativeDialog>
  );
}

export interface PendingLinkRequest {
  fromItem: WorkItem;
  toItem: WorkItem;
}

export function LinkDependencyDialog({
  request,
  busy,
  onClose,
  onConfirm,
}: {
  request: PendingLinkRequest | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (type: 'blocks' | 'relates_to', note: string) => Promise<void>;
}) {
  const [depType, setDepType] = useState<'blocks' | 'relates_to'>('blocks');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (request) {
      setDepType('blocks');
      setNote('');
    }
  }, [request]);

  if (!request) return null;

  return (
    <NativeDialog
      open={Boolean(request)}
      onClose={busy ? () => {} : onClose}
      title="建立任务依赖关系"
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-4">
        <div className="p-3.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-2">
          <div className="flex items-center gap-2 text-xs text-[#465B78]">
            <GitBranch className="w-3.5 h-3.5 text-[#21569E]" />
            <span>即将建立以下任务间的排期依赖</span>
          </div>
          <div className="flex flex-col gap-1.5 text-[13px]">
            <div className="font-semibold text-[#0F2544]">前置任务：{request.fromItem.title}</div>
            <div className="text-xs font-semibold text-[#21569E] pl-2">
              ↓ {depType === 'blocks' ? '阻塞前置（前置未完成将影响下游）' : '业务关联（仅供参考）'}
            </div>
            <div className="font-semibold text-[#0F2544]">后置任务：{request.toItem.title}</div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[#0F2544]">依赖类型</div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDepType('blocks')}
              className={`px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                depType === 'blocks'
                  ? 'border-[#21569E] bg-[#EEF4FB] text-[#0D306F]'
                  : 'border-[#DCE5F2] bg-white text-[#465B78] hover:bg-[#F8FAFD]'
              }`}
            >
              <div className="text-xs font-semibold">前置阻塞（推荐）</div>
              <div className="text-[11px] opacity-80 mt-0.5">支持阻塞传导告警与调期联动顺延</div>
            </button>
            <button
              type="button"
              onClick={() => setDepType('relates_to')}
              className={`px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                depType === 'relates_to'
                  ? 'border-[#21569E] bg-[#EEF4FB] text-[#0D306F]'
                  : 'border-[#DCE5F2] bg-white text-[#465B78] hover:bg-[#F8FAFD]'
              }`}
            >
              <div className="text-xs font-semibold">业务关联</div>
              <div className="text-[11px] opacity-80 mt-0.5">虚线标注关联关系，不触发阻塞顺延</div>
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-[#0F2544]" htmlFor="gantt-dep-note">
            依赖说明（可选）
          </label>
          <input
            id="gantt-dep-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：需待接口文档定稿后方可进入联调"
            className={inputCls}
          />
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-[#E8EFF8]">
          <button type="button" disabled={busy} onClick={onClose} className={btnSecondary}>
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm(depType, note.trim())}
            className={btnPrimary}
          >
            {busy ? '正在建立...' : '确认建立依赖'}
          </button>
        </div>
      </div>
    </NativeDialog>
  );
}

export function InspectDependencyDialog({
  dependency,
  fromItem,
  toItem,
  canDelete,
  busy,
  onClose,
  onDelete,
}: {
  dependency: TaskDependency | null;
  fromItem?: WorkItem;
  toItem?: WorkItem;
  canDelete: boolean;
  busy: boolean;
  onClose: () => void;
  onDelete: (depId: string) => Promise<void>;
}) {
  if (!dependency) return null;

  return (
    <NativeDialog
      open={Boolean(dependency)}
      onClose={busy ? () => {} : onClose}
      title="任务依赖详情"
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        <div className="p-3.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-1.5 text-[13px]">
          <div className="font-semibold text-[#0F2544]">前置任务：{fromItem?.title || dependency.fromWorkItemId}</div>
          <div className="text-xs font-semibold text-[#21569E] pl-2">
            ↓ {dependency.type === 'blocks' ? '前置阻塞' : '业务关联'}
          </div>
          <div className="font-semibold text-[#0F2544]">后置任务：{toItem?.title || dependency.toWorkItemId}</div>
          {dependency.note && (
            <div className="text-xs text-[#465B78] pt-1.5 border-t border-[#DCE5F2]">说明：{dependency.note}</div>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          {canDelete ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDelete(dependency.id)}
              className={btnDanger}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {busy ? '删除中...' : '解除此依赖'}
            </button>
          ) : (
            <span className="text-xs text-[#697D9B]">当前账号无编辑依赖权限</span>
          )}
          <button type="button" disabled={busy} onClick={onClose} className={btnSecondary}>
            关闭
          </button>
        </div>
      </div>
    </NativeDialog>
  );
}
