/**
 * 本地自动化/验收钩子：把交班场景的领域服务挂到 window，
 * 便于浏览器验收脚本在 UI 之外直接核对数据与办理规则。
 * 纯本地数据，不发起任何网络请求。
 */
import { allRows, storageKey } from '@/data/local-store'
import * as ops from '@/domain/handover-ops'
import { dispatchHandoverToDeviceTodos } from '@/domain/handover-ops'
import { handoverSummaryForPerson, getDevicesForHandover } from '@/domain/handover'

export type HandoverDeskHook = {
  storageKey: () => string
  entries: () => Record<string, unknown>
  getOperator: () => string
  setOperator: (name: string) => string
  operatorOptions: () => ops.OperatorOption[]
  delegations: () => ops.DelegationInfo[]
  deviceTodos: () => ops.DeviceTodo[]
  completions: () => EntryRowLike[]
  scopeDevices: (person: string) => unknown[]
  summary: (person: string) => ReturnType<typeof handoverSummaryForPerson>
  dispatch: (selector: string | number) => ops.DispatchOutcome | ops.OpResult
  verifyDelegation: (code: string, verifyCode?: string) => ops.OpResult
  transfer: (input: ops.TransferInput) => ops.OpResult
  complete: (input: ops.CompleteInput | string | number, actor?: string, verifyCode?: string) => ops.OpResult
}

type EntryRowLike = Record<string, string | number | boolean>

declare global {
  interface Window {
    __HANDOVER_DESK__?: HandoverDeskHook
  }
}

export function installHandoverDeskHook(): void {
  if (typeof window === 'undefined') return
  const hook: HandoverDeskHook = {
    storageKey: () => storageKey(),
    entries: () => allRows() as Record<string, unknown>,
    getOperator: () => ops.getCurrentOperator(),
    setOperator: (name) => ops.setCurrentOperator(name),
    operatorOptions: () => ops.getOperatorOptions(),
    delegations: () => ops.collectDelegations(),
    deviceTodos: () => ops.getDeviceTodos(),
    completions: () => ops.getCompletionRecords(),
    scopeDevices: (person) => getDevicesForHandover(person),
    summary: (person) => handoverSummaryForPerson(person),
    dispatch: (selector) => {
      const row = ops.findHandoverByCodeOrId(selector)
      if (!row) return { ok: false, code: 'HANDOVER_NOT_FOUND', message: `未找到交班编号 ${String(selector)}` }
      return dispatchHandoverToDeviceTodos(row)
    },
    verifyDelegation: (code, verifyCode) => ops.verifyDelegation(code, verifyCode),
    transfer: (input) => ops.transferResponsibility(input),
    complete: (input, actor, verifyCode) => {
      if (typeof input === 'string' || typeof input === 'number') {
        return ops.completeHandoverMaintenance({ selector: input, actor, verifyCode })
      }
      return ops.completeHandoverMaintenance(input)
    },
  }
  window.__HANDOVER_DESK__ = hook
}
