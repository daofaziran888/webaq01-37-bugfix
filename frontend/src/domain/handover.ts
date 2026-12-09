import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { ownerMatches } from './ownership'

export const MODULE = 'handover'
export const ENTITY = '班次交班'
export const NAME = '班次交班'
export const OPERATION_TERM = "确认交班"
export const FIELDS = ["交班人员", "接班人员", "待办事项", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["交班人员", "接班人员", "待办事项"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认交班": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

// === 跨模块业务逻辑 ===

/** 获取交班人员的未处理超标报警（消费者：handover→alert） */
export function getUnresolvedAlertsForHandover(personName: string): EntryRow[] {
  return listRows('alert').filter((r) =>
    String(r['通知对象']).includes(personName) && r.pending
  )
}

/** 设备是否仍在待办范围：显式 pending，或处于未完结状态。 */
export function deviceStillPending(row: EntryRow): boolean {
  if (row.pending === true) return true
  const status = String(row.status || '')
  return status === '草稿' || status === '待确认'
}

/**
 * 获取交班人员的设备维护提醒（消费者：handover→device）。
 *
 * 归属按真实姓名「精确令牌」匹配：林静的交班只统计负责人恰好为
 * 「林静」（或包含林静的多人归属令牌）的设备，绝不会把「林静茹」
 * 名下的设备算进来——此前的 `includes` 子串匹配正是 1 台变 2 台的根因。
 */
export function getDevicesForHandover(personName: string): EntryRow[] {
  return listRows('device').filter((r) =>
    ownerMatches(r['负责人'], personName) && deviceStillPending(r)
  )
}

/** 按交班记录取本次维护归属范围内的设备（以交班人员真实姓名为准）。 */
export function getScopeDevicesForHandover(handoverRow: EntryRow): EntryRow[] {
  const person = String(handoverRow['交班人员'] ?? '').trim()
  if (!person) return []
  return getDevicesForHandover(person)
}

/**
 * 台账中与某交班编号关联的设备（已被分派标记过的设备）。
 * 用于核对「同一份交班在设备页面对应到的真实设备」。
 */
export function getLinkedDevicesForHandoverCode(handoverCode: string): EntryRow[] {
  const code = String(handoverCode ?? '').trim()
  if (!code) return []
  return listRows('device').filter((r) =>
    String(r['分派交班编号'] ?? '').trim() === code ||
    String(r['附注'] ?? '').includes(code) ||
    String(r['来源交班编号'] ?? '').trim() === code,
  )
}

/** 获取待审核列表（消费者：handover→audit） */
export function getPendingAuditsForHandover(): EntryRow[] {
  return listRows('audit').filter((r) => r.pending)
}

/** 交班确认时汇总所有待办（消费者-转换者：handover→多模块聚合） */
export function handoverSummaryForPerson(personName: string) {
  const alerts = getUnresolvedAlertsForHandover(personName)
  const devices = getDevicesForHandover(personName)
  const audits = getPendingAuditsForHandover()

  return {
    personName,
    unmatchedAlerts: alerts.length,
    unmatchedDevices: devices.length,
    pendingAudits: audits.length,
    totalPendingItems: alerts.length + devices.length + audits.length,
  }
}

/** 交班后自动生成对接人巡检提醒（写入者：handover→patrol 间接通知） */
export function generateHandoverPatrolReminder(handoverRow: EntryRow): { message: string; affectedDevices: number } {
  const devices = getDevicesForHandover(String(handoverRow['交班人员'] || ''))
  const overdueDevices = devices.filter((d) => {
    try { return new Date(String(d['下次维护'] || '')) < new Date() } catch { return false }
  })
  return {
    message: overdueDevices.length > 0
      ? `接班后需优先巡检 ${overdueDevices.length} 台超期设备`
      : '无超期设备，按常规路径巡查',
    affectedDevices: overdueDevices.length,
  }
}