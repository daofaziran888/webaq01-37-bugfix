/**
 * 班次交班场景的跨模块办理服务：
 *
 * 1. 交班确认 → 按真实姓名归属把设备分派成「设备待办」（deviceTodo）；
 * 2. 临时代办委托（可核验）的发现、核验与授权；
 * 3. 原接班人 / 合法代办人办理原交班编号的权限冲突规则；
 * 4. 责任明确移交后，原人员转为只读查回；
 * 5. 同一交班编号的办理幂等 + 并发 CAS：只接受一次真正办理。
 *
 * 所有数据仍落在 local-store 的同一份 localStorage 数据块中，
 * 因此浏览器刷新、切换页面后状态都还在，也兼容既有 HAND-xxxx 交班号。
 */
import { allRows, listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { getScopeDevicesForHandover } from './handover'
import { normalizePersonName, ownerMatches } from './ownership'

export const DEVICE_TODO_KEY = 'deviceTodo'
export const COMPLETION_KEY = 'handoverCompletion'
export const OPERATOR_STORAGE_KEY = 'enviro-monitor-desk:operator'

/** 委托数据可能被播种在这些专用键下。 */
const DELEGATION_STORE_KEYS = [
  'handoverDelegation',
  'delegation',
  'proxy',
  'entrust',
  'mandate',
  'delegates',
  'agentDelegation',
]

/** 本模块自己写入的办理流水，绝不能被当作委托记录回扫。 */
const INTERNAL_STORE_KEYS = [DEVICE_TODO_KEY, COMPLETION_KEY]

const AGENT_FIELD_PATTERN = /(代办人|被委托人|代理人|代办人员|代办|经办人|受托人)/
const DELEGATION_CODE_PATTERN = /(委托编号|代办编号|授权编号|委托单号|凭证编号|核验编号|委托号)/
const HANDOVER_CODE_ALIASES = ['交班编号', '交班号', '原编号', '关联交班编号', '关联交班', '交班登记编号', 'handoverCode', '关联编号']
const AGENT_ALIASES = ['代办人', '被委托人', '代理人', '代办人员', '经办人', '受托人']
const PRINCIPAL_ALIASES = ['委托人', '委托人员', '授权人', '交班人员', '负责人']
const CODE_ALIASES = ['委托编号', '代办编号', '授权编号', '委托单号', '凭证编号', '核验编号', '委托号', '登记编号']
const VERIFY_ALIASES = ['核验码', '验证码', '核验凭证', '凭证码', '授权码', '校验码', '核验密码']
const STATUS_ALIASES = ['代办状态', '委托状态', '授权状态', '核验状态', '办理状态', '状态', 'status']
const DEVICE_ALIASES = ['设备编号', '关联设备编号', '关联设备', '设备']

export type OpResult = {
  ok: boolean
  code: string
  message: string
  [key: string]: unknown
}

export type DeviceTodo = EntryRow & {
  todoKey?: string
  来源交班编号?: string
  设备编号?: string
  负责人?: string
  接班人员?: string
  办理人?: string
  办理时间?: string
}

export type DelegationInfo = {
  sourceKey: string
  rowId: number
  code: string
  handoverCode: string
  principal: string
  agent: string
  verifyCode: string
  rawStatus: string
  deviceCode: string
  revoked: boolean
  transferred: boolean
  verified: boolean
  needVerify: boolean
  raw: EntryRow
}

export type OperatorOption = { name: string; role: string }

function timestamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function pickField(row: EntryRow, aliases: string[]): string {
  for (const alias of aliases) {
    const value = row[alias]
    if (value !== undefined && String(value).trim() !== '') return String(value).trim()
  }
  return ''
}

function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((r) => Number(r.id) || 0)) + 1
}

function fail(code: string, message: string, extra: Record<string, unknown> = {}): OpResult {
  return { ok: false, code, message, ...extra }
}

function ok(message: string, extra: Record<string, unknown> = {}): OpResult {
  return { ok: true, code: 'OK', message, ...extra }
}

// ---------------------------------------------------------------------------
// 当前办理人（角色身份），保存在浏览器本地，可由界面切换或自动化钩子设置
// ---------------------------------------------------------------------------

export function getCurrentOperator(): string {
  if (typeof window === 'undefined' || !window.localStorage) return ''
  try {
    const raw = window.localStorage.getItem(OPERATOR_STORAGE_KEY)
    if (!raw) return ''
    const parsed = JSON.parse(raw) as { name?: string }
    return normalizePersonName(parsed.name ?? '')
  } catch {
    return ''
  }
}

export function setCurrentOperator(name: unknown): string {
  const value = normalizePersonName(name)
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(OPERATOR_STORAGE_KEY, JSON.stringify({ name: value, updatedAt: Date.now() }))
  }
  return value
}

// ---------------------------------------------------------------------------
// 交班编号查找（兼容既有 HAND-xxxx / 任意原编号，也支持数字 id）
// ---------------------------------------------------------------------------

export function handoverCodeOf(row: EntryRow): string {
  return (
    String(row['登记编号'] ?? '').trim() ||
    String(row['交班编号'] ?? '').trim() ||
    String(row['原编号'] ?? '').trim() ||
    `HAND-${String(row.id).padStart(4, '0')}`
  )
}

export function findHandoverByCodeOrId(selector: string | number): EntryRow | undefined {
  const rows = listRows('handover')
  const s = String(selector ?? '').trim()
  if (!s) return undefined
  const exact = rows.find(
    (r) =>
      String(r['登记编号'] ?? '').trim() === s ||
      String(r['交班编号'] ?? '').trim() === s ||
      String(r['原编号'] ?? '').trim() === s,
  )
  if (exact) return exact
  const numeric = Number(s)
  if (s !== '' && !Number.isNaN(numeric)) {
    const byId = rows.find((r) => Number(r.id) === numeric)
    if (byId) return byId
  }
  return rows.find((r) => String(r['登记编号'] ?? '').includes(s))
}

// ---------------------------------------------------------------------------
// 临时代办委托发现（兼容多种播种字段/存储键编码）
// ---------------------------------------------------------------------------

function rowHasAgentField(row: EntryRow): boolean {
  return Object.keys(row).some(
    (k) => AGENT_FIELD_PATTERN.test(k) && String(row[k] ?? '').trim() !== '',
  )
}

function rowLooksLikeDelegation(row: EntryRow, fromDedicatedKey: boolean): boolean {
  // 有明确的代办人/被委托人字段，任意来源都认定为委托
  if (rowHasAgentField(row)) return true
  // 专用委托键里的记录允许只用编号+关联字段表达；
  // 从其它业务模块回扫时必须出现代办人字段，避免把设备待办等流水误判成委托。
  if (!fromDedicatedKey) return false
  const keys = Object.keys(row)
  const hasCode = keys.some(
    (k) => DELEGATION_CODE_PATTERN.test(k) && String(row[k] ?? '').trim() !== '',
  )
  const hasHandoverLink = keys.some(
    (k) => HANDOVER_CODE_ALIASES.includes(k) && String(row[k] ?? '').trim() !== '',
  )
  return hasCode && (hasHandoverLink || keys.some((k) => /委托|代办|代理/.test(k)))
}

function normalizeDelegation(row: EntryRow, sourceKey: string): DelegationInfo {
  const rawStatus = pickField(row, STATUS_ALIASES) || String(row.status ?? '')
  const statusText = rawStatus
  const revoked = /(撤销|作废|失效|已拒绝|终止|取消)/.test(statusText)
  const transferred =
    /(已移交|移交完成|已交给|转交完成)/.test(statusText) ||
    /(已移交|已交给)/.test(String(row['责任移交状态'] ?? ''))
  const verified =
    /(已核验|核验通过|验证通过|有效|生效|已授权|已确认|已办理)/.test(statusText) ||
    /(已核验|核验通过)/.test(String(row['核验状态'] ?? ''))
  const verifyCode = pickField(row, VERIFY_ALIASES)
  const needVerify =
    Boolean(verifyCode) &&
    !verified &&
    /(待核验|未核验|待验证|待确认|核验中)/.test(statusText)
  return {
    sourceKey,
    rowId: Number(row.id) || 0,
    code: pickField(row, CODE_ALIASES) || `DELEG-${Number(row.id) || 0}`,
    handoverCode: pickField(row, HANDOVER_CODE_ALIASES),
    principal: pickField(row, PRINCIPAL_ALIASES),
    agent: pickField(row, AGENT_ALIASES),
    verifyCode,
    rawStatus,
    deviceCode: pickField(row, DEVICE_ALIASES),
    revoked,
    transferred,
    verified: verified || (!verifyCode && !/(待核验|未核验|待验证)/.test(statusText)),
    needVerify,
    raw: row,
  }
}

export function collectDelegations(): DelegationInfo[] {
  const data = allRows() as Record<string, EntryRow[]>
  const found: DelegationInfo[] = []
  const seen = new Set<string>()
  const push = (row: EntryRow, sourceKey: string, dedicated: boolean) => {
    if (INTERNAL_STORE_KEYS.includes(sourceKey)) return
    if (!rowLooksLikeDelegation(row, dedicated)) return
    const info = normalizeDelegation(row, sourceKey)
    if (!info.agent && !info.code) return
    const dedupeKey = `${sourceKey}:${info.rowId}:${info.code}:${info.agent}:${info.handoverCode}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    found.push(info)
  }
  for (const key of DELEGATION_STORE_KEYS) {
    for (const row of data[key] ?? []) push(row, key, true)
  }
  for (const row of data['handover'] ?? []) push(row, 'handover', false)
  for (const [key, rows] of Object.entries(data)) {
    if (key === 'handover' || DELEGATION_STORE_KEYS.includes(key) || INTERNAL_STORE_KEYS.includes(key)) continue
    for (const row of rows) push(row, key, false)
  }
  return found
}

/** 找出与某份交班（原编号/关联设备）挂钩的全部委托。 */
export function getDelegationsForHandover(handoverRow: EntryRow): DelegationInfo[] {
  const code = handoverCodeOf(handoverRow)
  const scopeDevices = getScopeDevicesForHandover(handoverRow).map((d) => String(d['设备编号'] ?? '').trim())
  return collectDelegations().filter((d) => {
    if (d.handoverCode) {
      if (d.handoverCode === code || code.includes(d.handoverCode) || d.handoverCode.includes(code)) {
        return true
      }
    }
    if (d.deviceCode) {
      const linkedToDevice = scopeDevices.some((dc) => {
        return Boolean(dc) && (dc === d.deviceCode || dc.includes(d.deviceCode) || d.deviceCode.includes(dc))
      })
      if (linkedToDevice) return true
    }
    // 委托正文/附注里写明了原交班号
    const blob = JSON.stringify(d.raw)
    return code ? blob.includes(code) : false
  })
}

function persistDelegationRow(info: DelegationInfo, patch: Record<string, string | number | boolean>): void {
  const rows = listRows(info.sourceKey)
  const idx = rows.findIndex((r) => Number(r.id) === info.rowId)
  if (idx < 0) return
  const next = [...rows]
  next[idx] = { ...next[idx], ...patch }
  saveRows(info.sourceKey, next)
}

/**
 * 核验临时代办委托。提供正确核验码则通过；委托本身没有核验码字段时，
 * 视为「本人可核验凭证」已登记，直接完成核验登记。
 */
export function verifyDelegation(delegationCode: string, verifyCode?: string): OpResult {
  const code = String(delegationCode ?? '').trim()
  const info = collectDelegations().find((d) => d.code === code)
  if (!info) return fail('DELEGATION_NOT_FOUND', `没有找到编号为 ${code} 的代办委托`)
  if (info.revoked) return fail('DELEGATION_REVOKED', `委托 ${code} 已撤销/失效，不能办理`)
  if (info.verifyCode && verifyCode !== undefined && String(verifyCode).trim() !== info.verifyCode) {
    return fail('VERIFY_CODE_MISMATCH', '核验码不正确，无法确认代办委托的合法性')
  }
  const patch: Record<string, string | number | boolean> = {
    核验状态: '已核验',
    代办状态: '已核验',
    委托状态: '已核验',
    status: '已核验',
  }
  persistDelegationRow(info, patch)
  if (info.sourceKey === 'handover') {
    const ho = listRows('handover')
    const idx = ho.findIndex((r) => Number(r.id) === info.rowId)
    if (idx >= 0) {
      const next = [...ho]
      next[idx] = { ...next[idx], 代办核验状态: '已核验' }
      saveRows('handover', next)
    }
  }
  return ok(`代办委托 ${code}（代办人：${info.agent || '未登记'}）已核验通过`, { delegation: info.code })
}

// ---------------------------------------------------------------------------
// 当前可切换的办理人选项（来自交班记录与委托数据中的真实姓名）
// ---------------------------------------------------------------------------

export function getOperatorOptions(): OperatorOption[] {
  const options = new Map<string, string>()
  const add = (name: unknown, role: string) => {
    const n = normalizePersonName(name)
    if (!n) return
    if (!options.has(n)) options.set(n, role)
  }
  for (const h of listRows('handover')) {
    const successor = String(h['接班人员'] ?? '').trim()
    const outgoing = String(h['交班人员'] ?? '').trim()
    if (successor) add(successor, '原接班人（交班接班范围）')
    if (outgoing && outgoing !== successor) add(outgoing, '交班人员 / 原值班人')
    add(h['负责人'], '交班负责人')
  }
  for (const d of collectDelegations()) {
    if (d.agent) add(d.agent, '合法代办人（临时代办委托）')
    if (d.principal) add(d.principal, '委托委托人')
  }
  for (const device of listRows('device')) {
    add(device['负责人'], '设备台账负责人')
  }
  return [...options.entries()].map(([name, role]) => ({ name, role }))
}

// ---------------------------------------------------------------------------
// 交班确认 → 设备待办分派（幂等）
// ---------------------------------------------------------------------------

export type DispatchOutcome = OpResult & {
  handoverCode: string
  owner: string
  scopeDeviceCodes: string[]
  todos: DeviceTodo[]
  created: number
  reused: number
}

export function dispatchHandoverToDeviceTodos(handoverRow: EntryRow): DispatchOutcome {
  const handoverCode = handoverCodeOf(handoverRow)
  const owner = String(handoverRow['交班人员'] ?? '').trim()
  const successor = String(handoverRow['接班人员'] ?? '').trim()
  const scope = getScopeDevicesForHandover(handoverRow)
  const now = timestamp()

  const deviceRows = listRows('device')
  const todoRows = listRows(DEVICE_TODO_KEY) as DeviceTodo[]
  const todos: DeviceTodo[] = []
  let created = 0
  let reused = 0
  const devicePatches = new Map<number, EntryRow>()

  for (const device of scope) {
    const deviceCode = String(device['设备编号'] ?? '').trim()
    const todoKey = `${handoverCode}::${deviceCode || String(device.id)}`
    const existing = todoRows.find((t) => String(t.todoKey ?? '') === todoKey)
    if (existing) {
      reused += 1
      todos.push(existing)
    } else {
      const todo: DeviceTodo = {
        id: nextId(todoRows),
        status: '待办理',
        pending: true,
        abnormal: true,
        todoKey,
        设备编号: deviceCode,
        设备台账id: Number(device.id) || 0,
        负责人: String(device['负责人'] ?? owner),
        交班人员: owner,
        接班人员: successor,
        来源交班编号: handoverCode,
        委托编号: String(handoverRow['委托编号'] ?? ''),
        待办内容: `交班 ${handoverCode} 分派维护巡检：设备 ${deviceCode}（负责人 ${String(device['负责人'] ?? owner)}）`,
        分派时间: now,
        办理人: '',
        办理时间: '',
        附注: `班次交班确认后按维护归属自动分派`,
      }
      todoRows.push(todo)
      todos.push(todo)
      created += 1
    }

    const idx = deviceRows.findIndex((r) => Number(r.id) === Number(device.id))
    if (idx >= 0) {
      const current = deviceRows[idx]
      const note = String(current['附注'] ?? '')
      const marker = `已分派交班 ${handoverCode}，接班 ${successor || '—'}，待办理`
      const patch: EntryRow = {
        ...current,
        pending: true,
        分派交班编号: handoverCode,
        分派接班人员: successor,
        分派状态: '已分派待办理',
        分派时间: String(current['分派时间'] ?? now),
      }
      if (!note.includes(handoverCode)) {
        patch['附注'] = note ? `${note}｜${marker}` : marker
      }
      devicePatches.set(idx, patch)
    }
  }

  if (devicePatches.size > 0) {
    saveRows(
      'device',
      deviceRows.map((r, i) => devicePatches.get(i) ?? r),
    )
  }
  saveRows(DEVICE_TODO_KEY, todoRows)

  const codes = scope.map((d) => String(d['设备编号'] ?? '').trim()).filter(Boolean)
  return {
    ok: true,
    code: 'DISPATCHED',
    handoverCode,
    owner,
    scopeDeviceCodes: codes,
    todos,
    created,
    reused,
    message:
      `交班 ${handoverCode} 已按「${owner || '交班人员'}」的真实维护归属分派 ${scope.length} 台设备待办` +
      (codes.length ? `：${codes.join('、')}` : '（无匹配设备）') +
      `；新建待办 ${created} 条，复用 ${reused} 条。`,
  }
}

export function getDeviceTodos(): DeviceTodo[] {
  return listRows(DEVICE_TODO_KEY) as DeviceTodo[]
}

export function getCompletionRecords(): EntryRow[] {
  return listRows(COMPLETION_KEY)
}

function completionForCode(code: string): EntryRow | undefined {
  return listRows(COMPLETION_KEY).find(
    (r) => String(r['交班编号'] ?? r['登记编号'] ?? '') === code,
  )
}

export function getTransferState(handover: EntryRow, delegations: DelegationInfo[]): { transferred: boolean; agent: string } {
  const handoverTransfer = String(handover['责任移交状态'] ?? handover['移交状态'] ?? '')
  if (/(已移交|已交给|移交完成)/.test(handoverTransfer)) {
    return { transferred: true, agent: normalizePersonName(handover['责任代办人'] ?? handover['代办人'] ?? '') }
  }
  const transferredDelegation = delegations.find((d) => d.transferred && !d.revoked && d.agent)
  if (transferredDelegation) {
    return { transferred: true, agent: transferredDelegation.agent }
  }
  return { transferred: false, agent: '' }
}

// ---------------------------------------------------------------------------
// 责任明确移交：原接班人 → 合法代办人；移交后原人员只读查回
// ---------------------------------------------------------------------------

export type TransferInput = { selector: string | number; agent?: string; actor?: string }

export function transferResponsibility(input: TransferInput): OpResult {
  const handover = findHandoverByCodeOrId(input.selector)
  if (!handover) return fail('HANDOVER_NOT_FOUND', `没有找到原编号为 ${String(input.selector)} 的交班记录`)
  const code = handoverCodeOf(handover)
  const delegations = getDelegationsForHandover(handover).filter((d) => !d.revoked && d.agent)
  const wantedAgent = normalizePersonName(input.agent ?? '')
  const delegation =
    (wantedAgent ? delegations.find((d) => d.agent === wantedAgent) : undefined) ??
    delegations.find((d) => d.verified || d.needVerify === false) ??
    delegations[0]
  if (!delegation) {
    return fail('NO_LEGAL_PROXY', `交班 ${code} 没有可核验的合法代办委托，不能移交责任`)
  }
  const successor = String(handover['接班人员'] ?? '').trim()
  const now = timestamp()
  const actor = normalizePersonName(input.actor || getCurrentOperator() || successor)

  const hoRows = listRows('handover')
  const idx = hoRows.findIndex((r) => Number(r.id) === Number(handover.id))
  if (idx >= 0) {
    const next = [...hoRows]
    next[idx] = {
      ...next[idx],
      责任移交状态: '已移交',
      责任代办人: delegation.agent,
      移交时间: now,
      移交经办人: actor,
      移交说明: `原接班人 ${successor || '原值班人'} 已将交班 ${code} 本次维护责任明确交给合法代办人 ${delegation.agent}，原人员仅可只读查回。`,
    }
    saveRows('handover', next)
  }
  persistDelegationRow(delegation, {
    责任移交状态: '已移交',
    代办状态: '已移交',
    委托状态: '已移交',
    status: '已移交',
  })

  return ok(
    `交班 ${code} 的本次维护责任已明确移交合法代办人「${delegation.agent}」；原接班人「${successor}」此后仅可只读查回。`,
    { handoverCode: code, agent: delegation.agent, readOnlyActors: [successor].filter(Boolean) },
  )
}

// ---------------------------------------------------------------------------
// 办理原编号：权限冲突裁决 + 并发幂等（只接受一次真正办理）
// ---------------------------------------------------------------------------

export type CompleteInput = {
  selector: string | number
  actor?: string
  verifyCode?: string
}

const inFlightCodes = new Set<string>()

export function completeHandoverMaintenance(input: CompleteInput): OpResult {
  const handover = findHandoverByCodeOrId(input.selector)
  if (!handover) {
    return fail('HANDOVER_NOT_FOUND', `没有找到原编号为 ${String(input.selector)} 的交班记录，无法办理`)
  }
  const code = handoverCodeOf(handover)

  // 并发/重复提交的第一道 CAS：进程内办理锁 + 已完成凭证。
  if (inFlightCodes.has(code)) {
    return fail('IN_FLIGHT', `交班 ${code} 正在办理中，并发提交只接受一次办理`)
  }
  const already = completionForCode(code)
  const alreadyDone = String(handover['维护办理状态'] ?? '') === '已完成'
  if (already || alreadyDone) {
    const who = String(already?.['办理人'] ?? handover['办理人'] ?? '已办理方')
    return fail(
      'ALREADY_COMPLETED',
      `交班 ${code} 的维护已由「${who}」实际办理完成；重复/并发提交不再受理，只接受一次真正办理。`,
      { handoverCode: code, completedBy: who },
    )
  }

  inFlightCodes.add(code)
  try {
    const successor = String(handover['接班人员'] ?? '').trim()
    const outgoing = String(handover['交班人员'] ?? '').trim()
    const actor = normalizePersonName(input.actor || getCurrentOperator() || successor)
    if (!actor) return fail('NO_ACTOR', '请先选择当前办理人')

    const delegations = getDelegationsForHandover(handover)
    const transfer = getTransferState(handover, delegations)
    const proxy = delegations.find((d) => d.agent === actor)

    // 移交后：只有合法代办人能办，原接班人/原值班人只读。
    if (transfer.transferred) {
      if (actor === transfer.agent && proxy && !proxy.revoked) {
        const verified = ensureProxyVerified(proxy, input.verifyCode)
        if (!verified.ok) return verified.result
      } else if (actor === successor || actor === outgoing) {
        return fail(
          'READ_ONLY_AFTER_TRANSFER',
          `本次责任已明确移交合法代办人「${transfer.agent}」，原人员「${actor}」只能只读查回，不能再办理。`,
          { handoverCode: code, readOnly: true, agent: transfer.agent },
        )
      } else {
        return fail(
          'FORBIDDEN_AFTER_TRANSFER',
          `交班 ${code} 已移交代办人「${transfer.agent}」，「${actor}」不在合法办理权限内。`,
          { handoverCode: code },
        )
      }
    } else {
      // 未移交的冲突态：原接班人（及交班原值班人）可以办完已接手的维护。
      const isOriginalParty = actor === successor || (outgoing && actor === outgoing)
      if (isOriginalParty) {
        // 原值班人办理：无需委托核验。
      } else if (proxy) {
        if (proxy.revoked) {
          return fail('DELEGATION_REVOKED', `代办委托 ${proxy.code} 已撤销/失效，「${actor}」不能办理`)
        }
        const verified = ensureProxyVerified(proxy, input.verifyCode)
        if (!verified.ok) return verified.result
      } else {
        const candidates = [successor, outgoing, ...delegations.map((d) => d.agent)].filter(Boolean)
        return fail(
          'NOT_AUTHORIZED',
          `「${actor}」不在交班 ${code} 的原接班范围，也不是该交班名下可核验的合法代办人；可办理方：${[...new Set(candidates)].join('、') || '无'}。`,
          { handoverCode: code, allowedActors: [...new Set(candidates)] },
        )
      }
    }

    // 先确保设备待办已按归属分派（允许未经「确认交班」直接办理原编号）。
    const dispatch = dispatchHandoverToDeviceTodos(handover)
    const now = timestamp()
    const credential = `CMP-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`

    // 1) 落办理凭证
    const completions = listRows(COMPLETION_KEY)
    const completion: EntryRow = {
      id: nextId(completions),
      status: '已完成',
      pending: false,
      abnormal: false,
      交班编号: code,
      登记编号: code,
      handoverId: Number(handover.id) || 0,
      办理人: actor,
      办理时间: now,
      办理结果: '本次维护已实际完成',
      办理凭证: credential,
      办理方式: transfer.transferred ? '合法代办人办理（责任已移交）' : '原接班/值班人办理',
    }
    saveRows(COMPLETION_KEY, [...completions, completion])

    // 2) 回写交班记录
    const hoRows = listRows('handover')
    const hoIdx = hoRows.findIndex((r) => Number(r.id) === Number(handover.id))
    if (hoIdx >= 0) {
      const nextHo = [...hoRows]
      nextHo[hoIdx] = {
        ...nextHo[hoIdx],
        维护办理状态: '已完成',
        办理人: actor,
        办理时间: now,
        办理凭证: credential,
        pending: false,
      }
      saveRows('handover', nextHo)
    }

    // 3) 关闭该交班下的设备待办
    const todoRows = listRows(DEVICE_TODO_KEY) as DeviceTodo[]
    saveRows(
      DEVICE_TODO_KEY,
      todoRows.map((t) =>
        String(t['来源交班编号'] ?? '') === code
          ? { ...t, status: '已完成', pending: false, abnormal: false, 办理人: actor, 办理时间: now }
          : t,
      ),
    )

    // 4) 回写设备台账关联行（只动本次归属范围内、与该编号关联的设备）
    const scopeCodes = new Set(dispatch.scopeDeviceCodes)
    const deviceRows = listRows('device')
    saveRows(
      'device',
      deviceRows.map((d) => {
        const linkedCode = String(d['分派交班编号'] ?? '')
        const deviceCode = String(d['设备编号'] ?? '').trim()
        const inScope = linkedCode === code || (linkedCode === '' && scopeCodes.has(deviceCode) && ownerMatches(d['负责人'], handover['交班人员']))
        if (!inScope) return d
        return { ...d, 维护状态: '已完成', 维护办理人: actor, 维护完成时间: now }
      }),
    )

    return ok(
      `交班 ${code} 的维护已由「${actor}」实际办理完成（凭证 ${credential}），关联 ${dispatch.scopeDeviceCodes.length} 台设备待办已闭环；后续重复/并发提交将被拒绝。`,
      {
        handoverCode: code,
        completedBy: actor,
        credential,
        completedAt: now,
        deviceCodes: dispatch.scopeDeviceCodes,
        transferred: transfer.transferred,
      },
    )
  } finally {
    inFlightCodes.delete(code)
  }
}

function ensureProxyVerified(
  proxy: DelegationInfo,
  verifyCode?: string,
): { ok: true } | { ok: false; result: OpResult } {
  if (!proxy.needVerify) return { ok: true }
  if (verifyCode !== undefined && String(verifyCode).trim() === proxy.verifyCode) {
    verifyDelegation(proxy.code, verifyCode)
    return { ok: true }
  }
  if (verifyCode !== undefined && String(verifyCode).trim() !== '') {
    return { ok: false, result: fail('VERIFY_CODE_MISMATCH', `代办委托 ${proxy.code} 核验码不正确，不能以代办人身份办理`) }
  }
  return {
    ok: false,
    result: fail('NEED_VERIFY', `代办人「${proxy.agent}」的委托 ${proxy.code} 尚待本人核验，请先在代办委托面板输入核验码完成核验`),
  }
}
