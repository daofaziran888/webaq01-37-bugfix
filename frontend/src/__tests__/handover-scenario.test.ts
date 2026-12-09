/**
 * 交班归属修复 + 代办委托权限 + 并发幂等回归测试。
 * 对应任务场景：林静 / 周仪 / 林静茹 的姓名归属冲突，
 * 以及原接班人 vs 合法代办人办理原交班编号的裁决。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { saveRows, listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { ownerMatches } from '@/domain/ownership'
import { getDevicesForHandover, handoverSummaryForPerson } from '@/domain/handover'
import {
  dispatchHandoverToDeviceTodos,
  completeHandoverMaintenance,
  transferResponsibility,
  verifyDelegation,
  collectDelegations,
  setCurrentOperator,
  DEVICE_TODO_KEY,
  COMPLETION_KEY,
} from '@/domain/handover-ops'

function deviceRow(over: Partial<EntryRow> & { id: number; 设备编号: string; 负责人: string }): EntryRow {
  return {
    status: '已确认',
    pending: true,
    abnormal: true,
    校准日期: '2026-06-01',
    下次维护: '2026-12-01',
    登记编号: over.设备编号,
    生效版本: 'v1',
    附注: '',
    ...over,
  } as EntryRow
}

function handoverRow(over: Partial<EntryRow> & { id: number; 登记编号: string }): EntryRow {
  return {
    status: '待确认',
    pending: true,
    abnormal: true,
    交班人员: '林静',
    接班人员: '周仪',
    待办事项: '交班巡检',
    负责人: '林静',
    生效版本: 'v1',
    附注: '',
    ...over,
  } as EntryRow
}

function listHandover(id: number): EntryRow {
  return listRows('handover').find((r) => Number(r.id) === id) as EntryRow
}

const linjingDevice = () =>
  deviceRow({ id: 201, 设备编号: 'DEV-LJ-01', 负责人: '林静', 附注: '原设备' })
const linjingruDevice = () =>
  deviceRow({ id: 202, 设备编号: 'DEV-LJR-01', 负责人: '林静茹', 附注: '林静茹设备' })
const otherLinjingDevice = () =>
  deviceRow({ id: 204, 设备编号: 'DEV-LJ-02', 负责人: '林静', 附注: '另一台已接手设备' })

function seedScenario2() {
  saveRows('handover', [
    handoverRow({ id: 301, 登记编号: 'HAND-2026-1210', 待办事项: '委托冲突' }),
  ])
  saveRows('device', [otherLinjingDevice(), linjingruDevice()])
  saveRows('handoverDelegation', [
    {
      id: 1,
      status: '待核验',
      委托编号: 'DEL-1',
      交班编号: 'HAND-2026-1210',
      委托人: '林静',
      代办人: '沈知行',
      核验码: 'VX-2026',
      设备编号: 'DEV-LJ-02',
    } as unknown as EntryRow,
  ])
  saveRows(DEVICE_TODO_KEY, [])
  saveRows(COMPLETION_KEY, [])
  setCurrentOperator('')
}

beforeEach(() => {
  localStorage.clear()
})

describe('人员归属精确匹配（林静 ≠ 林静茹）', () => {
  it('精确令牌命中本人', () => {
    expect(ownerMatches('林静', '林静')).toBe(true)
    expect(ownerMatches('林静、周仪', '周仪')).toBe(true)
    expect(ownerMatches('林静（设备组）', '林静')).toBe(true)
  })

  it('林静茹不会被林静的子串匹配误命中', () => {
    expect(ownerMatches('林静茹', '林静')).toBe(false)
    expect(ownerMatches('林静茹、王芳', '林静')).toBe(false)
  })

  it('getDevicesForHandover 只返回林静本人名下待办', () => {
    saveRows('device', [linjingDevice(), linjingruDevice(), otherLinjingDevice()])
    const codes = getDevicesForHandover('林静').map((d) => d['设备编号'])
    expect(codes.sort()).toEqual(['DEV-LJ-01', 'DEV-LJ-02'])
    expect(codes).not.toContain('DEV-LJR-01')
    expect(handoverSummaryForPerson('林静').unmatchedDevices).toBe(2)
  })
})

describe('交班确认 → 设备待办分派', () => {
  it('只分派精确归属设备，林静茹台账行保持不变且分派幂等', () => {
    saveRows('handover', [handoverRow({ id: 101, 登记编号: 'HAND-2026-1209' })])
    const ljr = linjingruDevice()
    saveRows('device', [linjingDevice(), ljr])
    saveRows(DEVICE_TODO_KEY, [])
    saveRows(COMPLETION_KEY, [])

    const result = dispatchHandoverToDeviceTodos(listHandover(101))
    expect(result.ok).toBe(true)
    expect(result.scopeDeviceCodes).toEqual(['DEV-LJ-01'])
    expect(result.todos).toHaveLength(1)
    expect(result.todos[0]['来源交班编号']).toBe('HAND-2026-1209')
    expect(result.todos[0]['接班人员']).toBe('周仪')

    const storedLjr = listRows('device').find((d) => Number(d.id) === 202)
    expect(storedLjr).toEqual(ljr)

    const todos = listRows(DEVICE_TODO_KEY)
    expect(todos).toHaveLength(1)
    expect(todos[0]['设备编号']).toBe('DEV-LJ-01')

    // 重复分派幂等，不产生重复待办
    const again = dispatchHandoverToDeviceTodos(listHandover(101))
    expect(again.created).toBe(0)
    expect(listRows(DEVICE_TODO_KEY)).toHaveLength(1)
  })
})

describe('原接班人 / 代办人办理原编号', () => {
  beforeEach(seedScenario2)

  it('原接班人周仪可以完成维护，且并发/重复提交只接受一次', () => {
    const first = completeHandoverMaintenance({ selector: 'HAND-2026-1210', actor: '周仪' })
    expect(first.ok).toBe(true)
    expect(first.message).toContain('周仪')

    // 同一调用栈内连续第二次（模拟并发提交）必须被 CAS 拒绝
    const second = completeHandoverMaintenance({ selector: 'HAND-2026-1210', actor: '沈知行', verifyCode: 'VX-2026' })
    expect(second.ok).toBe(false)
    expect(second.code).toBe('ALREADY_COMPLETED')

    const completions = listRows(COMPLETION_KEY)
    expect(completions).toHaveLength(1)
    expect(completions[0]['办理人']).toBe('周仪')

    const todos = listRows(DEVICE_TODO_KEY).filter((t) => t['来源交班编号'] === 'HAND-2026-1210')
    expect(todos).toHaveLength(1)
    expect(todos[0]['status']).toBe('已完成')
  })

  it('代办委托需核验；核验通过后代办人可办理', () => {
    const withoutVerify = completeHandoverMaintenance({ selector: 'HAND-2026-1210', actor: '沈知行' })
    expect(withoutVerify.ok).toBe(false)
    expect(withoutVerify.code).toBe('NEED_VERIFY')

    const wrong = verifyDelegation('DEL-1', 'BAD')
    expect(wrong.ok).toBe(false)
    expect(wrong.code).toBe('VERIFY_CODE_MISMATCH')

    const verified = verifyDelegation('DEL-1', 'VX-2026')
    expect(verified.ok).toBe(true)
    expect(collectDelegations()[0]?.verified).toBe(true)

    const done = completeHandoverMaintenance({ selector: 'HAND-2026-1210', actor: '沈知行' })
    expect(done.ok).toBe(true)
    expect(done.message).toContain('沈知行')
  })

  it('未在权限范围内的人员被拒绝', () => {
    const result = completeHandoverMaintenance({ selector: 'HAND-2026-1210', actor: '林静茹' })
    expect(result.ok).toBe(false)
    expect(result.code).toBe('NOT_AUTHORIZED')
    expect(listRows(COMPLETION_KEY)).toHaveLength(0)
  })

  it('明确移交后原接班人只读，只有合法代办人能办', () => {
    const transfer = transferResponsibility({ selector: 'HAND-2026-1210', actor: '周仪' })
    expect(transfer.ok).toBe(true)
    expect(transfer.message).toContain('沈知行')
    expect(transfer.message).toContain('只读查回')

    const original = completeHandoverMaintenance({ selector: 'HAND-2026-1210', actor: '周仪' })
    expect(original.ok).toBe(false)
    expect(original.code).toBe('READ_ONLY_AFTER_TRANSFER')

    // 原人员仍可查询：归属设备与交班记录都还在
    expect(getDevicesForHandover('林静').length).toBeGreaterThan(0)

    const proxy = completeHandoverMaintenance({
      selector: 'HAND-2026-1210',
      actor: '沈知行',
      verifyCode: 'VX-2026',
    })
    expect(proxy.ok).toBe(true)
    expect(proxy.message).toContain('沈知行')
    expect(listRows(COMPLETION_KEY)).toHaveLength(1)
  })

  it('兼容既有 HAND-0001 交班号格式', () => {
    saveRows('handover', [handoverRow({ id: 1, 登记编号: 'HAND-0001', 接班人员: '周仪' })])
    saveRows('device', [linjingDevice()])
    saveRows('handoverDelegation', [])
    saveRows(DEVICE_TODO_KEY, [])
    saveRows(COMPLETION_KEY, [])
    const result = completeHandoverMaintenance({ selector: 'HAND-0001', actor: '周仪' })
    expect(result.ok).toBe(true)
    expect(result).toHaveProperty('handoverCode', 'HAND-0001')
  })
})
