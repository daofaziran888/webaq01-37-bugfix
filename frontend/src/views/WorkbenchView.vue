<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button
          v-if="hasCrossModules"
          class="btn"
          data-testid="toggle-cross"
          type="button"
          @click="showCrossPanel = !showCrossPanel"
        >
          {{ showCrossPanel ? '收起' : '展开' }}关联数据
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <!-- 当前办理人切换：交班/设备页的权限动作按真实身份裁决 -->
    <div v-if="meta.key === 'handover' || meta.key === 'device'" class="operator-bar" data-testid="operator-bar">
      <span class="operator-label">当前办理人</span>
      <select
        v-model="currentOperator"
        class="operator-select"
        data-testid="operator-select"
        aria-label="选择当前办理人"
      >
        <option value="">默认：该行原接班人</option>
        <option v-for="opt in operatorOptions" :key="opt.name" :value="opt.name">
          {{ opt.name }}（{{ opt.role }}）
        </option>
      </select>
      <input
        v-model="currentOperator"
        class="operator-input"
        list="operator-name-options"
        data-testid="operator-input"
        placeholder="或直接输入办理人真实姓名"
        aria-label="直接输入当前办理人姓名"
      />
      <datalist id="operator-name-options">
        <option v-for="opt in operatorOptions" :key="opt.name" :value="opt.name"></option>
      </datalist>
      <div class="actor-chips">
        <button
          v-for="opt in operatorOptions"
          :key="`chip-${opt.name}`"
          type="button"
          class="actor-chip"
          :class="{ active: currentOperator === opt.name }"
          :data-testid="`actor-chip-${opt.name}`"
          :data-name="opt.name"
          :title="opt.role"
          @click="useActor(opt.name)"
        >
          {{ opt.name }}
        </button>
      </div>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <!-- 跨模块关联面板：放在查询表单之后展开，避免撑动查询按钮的垂直位置 -->
    <div v-if="showCrossPanel && crossModules.length > 0" class="cross-panel" data-testid="cross-panel">
      <h4>跨模块关联数据</h4>
      <div
        v-for="mod in crossModules"
        :key="mod.moduleKey"
        class="cross-section"
        :data-testid="`cross-section-${mod.moduleKey}`"
      >
        <h5>{{ mod.label }}<span v-if="mod.columns.length > 0"> ({{ mod.rows.length }} 条)</span></h5>
        <p v-if="mod.note" class="cross-note" data-testid="cross-note">{{ mod.note }}</p>
        <table v-if="mod.rows.length > 0" class="data-table compact">
          <thead>
            <tr>
              <th v-for="col in mod.columns" :key="col">{{ col }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in mod.rows.slice(0, 5)" :key="i">
              <td v-for="col in mod.columns" :key="col">{{ r[col] ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else-if="!mod.note" class="cross-empty">暂无关联数据</p>
      </div>
    </div>

    <!-- 临时代办委托面板（交班页） -->
    <div v-if="meta.key === 'handover' && delegations.length > 0" class="delegation-panel" data-testid="delegation-panel">
      <h4>临时代办委托（本人可核验）</h4>
      <div
        v-for="d in delegations"
        :key="`${d.sourceKey}-${d.rowId}-${d.code}`"
        class="delegation-card"
        :data-testid="`delegation-card-${d.code}`"
        :data-code="d.code"
        :data-agent="d.agent"
        :data-handover-code="d.handoverCode"
      >
        <div class="delegation-head">
          <strong>委托编号：{{ d.code }}</strong>
          <span class="delegation-status" :class="{ revoked: d.revoked, done: d.transferred || d.verified }">
            {{ d.rawStatus || (d.revoked ? '已撤销' : d.transferred ? '已移交' : d.verified ? '已核验' : '待核验') }}
          </span>
        </div>
        <dl class="delegation-fields">
          <dt>关联交班编号</dt><dd data-testid="delegation-handover-code">{{ d.handoverCode || '—' }}</dd>
          <dt>委托人</dt><dd>{{ d.principal || '—' }}</dd>
          <dt>合法代办人</dt><dd data-testid="delegation-agent-name">{{ d.agent || '—' }}</dd>
          <dt>核验凭证</dt><dd><code data-testid="delegation-verify-code-value">{{ d.verifyCode || '无独立核验码（委托登记即可核验）' }}</code></dd>
          <dt>关联设备</dt><dd>{{ d.deviceCode || '—' }}</dd>
        </dl>
        <div class="delegation-actions">
          <input
            v-model="verifyInputs[d.code]"
            class="verify-input"
            :data-testid="`verify-code-input-${d.code}`"
            placeholder="输入核验码"
            :aria-label="`委托 ${d.code} 核验码`"
          />
          <button class="btn" type="button" :data-testid="`verify-delegation-${d.code}`" @click="onVerifyDelegation(d)">
            核验委托
          </button>
          <button class="btn primary" type="button" :data-testid="`use-agent-${d.code}`" @click="useActor(d.agent)">
            以「{{ d.agent || '代办人' }}」为当前办理人
          </button>
        </div>
      </div>
    </div>

    <!-- 设备待办面板（设备页）：交班确认的分派结果落在这里 -->
    <div v-if="meta.key === 'device'" class="todo-panel" data-testid="device-todo-panel">
      <h4>
        设备待办（交班分派）
        <span class="todo-count" data-testid="device-todo-count">{{ deviceTodos.length }}</span>
      </h4>
      <p v-if="!deviceTodos.length" class="cross-empty" data-testid="device-todo-empty">
        暂无交班分派的设备待办；在「班次交班」页确认交班后，本次按真实归属分派的设备会出现在这里。
      </p>
      <table v-else class="data-table compact" data-testid="device-todo-table">
        <thead>
          <tr>
            <th>设备编号</th>
            <th>台账负责人</th>
            <th>交班人员</th>
            <th>接班人员</th>
            <th>来源交班编号</th>
            <th>待办状态</th>
            <th>办理人 / 时间</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in deviceTodos" :key="String(t.id)" :data-testid="`todo-row-${t.id}`" :data-handover-code="String(t['来源交班编号'] ?? '')">
            <td>{{ t['设备编号'] ?? '—' }}</td>
            <td>{{ t['负责人'] ?? '—' }}</td>
            <td>{{ t['交班人员'] ?? '—' }}</td>
            <td>{{ t['接班人员'] ?? '—' }}</td>
            <td>{{ t['来源交班编号'] ?? '—' }}</td>
            <td>
              <span class="todo-status" :class="String(t.status) === '已完成' ? 'is-done' : 'is-open'">
                {{ t.status }}
              </span>
            </td>
            <td>{{ t['办理人'] ? `${t['办理人']} / ${t['办理时间'] || ''}` : '待办理' }}</td>
            <td class="row-actions">
              <button
                v-if="String(t.status) !== '已完成'"
                class="link"
                type="button"
                :data-testid="`todo-complete-${t.id}`"
                :disabled="actionLock === t.id"
                @click="completeTodo(t)"
              >
                办理完成
              </button>
              <span v-else class="done-text">已闭环</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in rows"
          :key="String(row.id)"
          :data-testid="`row-${row.id}`"
          :data-status="String(row.status)"
          :data-handover-code="meta.key === 'handover' ? String(row['登记编号'] ?? '') : String(row['分派交班编号'] ?? '')"
          :data-maintenance-status="String(row['维护办理状态'] ?? row['分派状态'] ?? '')"
        >
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>
            {{ row.status }}
            <span
              v-if="meta.key === 'handover' && row['维护办理状态'] === '已完成'"
              class="done-tag"
              data-testid="handover-completed-badge"
            >
              维护已完成（{{ row['办理人'] }}）
            </span>
          </td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runActionWithSideEffect(action, row)"
            >
              {{ action }}
            </button>
            <template v-if="meta.key === 'handover'">
              <button
                class="link handover-handle"
                type="button"
                :data-testid="`action-${row.id}-办理维护`"
                :disabled="actionLock === row.id"
                @click="handleCompleteRow(row)"
              >
                {{ row['维护办理状态'] === '已完成' ? '维护已办理（可查回）' : '办理维护' }}
              </button>
              <button
                v-if="hasTransferableProxy(row)"
                class="link handover-transfer"
                type="button"
                :data-testid="`action-${row.id}-移交代办`"
                :disabled="actionLock === row.id"
                @click="handleTransferRow(row)"
              >
                移交代办人
              </button>
            </template>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="sideEffectNote" class="side-effect-note" data-testid="action-note">{{ sideEffectNote }}</span>
      <span v-if="errorMessage" class="error-text" data-testid="action-error">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import { allRows } from '@/data/local-store'

// 跨模块消费者
import { getWaterRecordsForStation, getAirRecordsForStation, getNoiseRecordsForStation, getPatrolPathsForStation, getAlertSummaryForStation, getDevicesForStation } from '@/domain/station'
import { submitWaterWithAlertCheck } from '@/domain/water'
import { checkNoiseAndAlert } from '@/domain/noise'
import { checkAirAndAlert } from '@/domain/air'
import { createAuditForLabReport } from '@/domain/lab'
import { checkCalibrationAndAlert, updateDeviceOnCalibration } from '@/domain/calibration'
import { sectionMonitoringSnapshot } from '@/domain/flow'
import { buildSampleTrace, suggestCalibrationForSample } from '@/domain/transfer'
import { createHandoverTodoForOverdueDevice } from '@/domain/device'
import { createHandoverOnAlertConfirm } from '@/domain/alert'
import { createAuditOnMonthlyConfirm } from '@/domain/monthly'
import { handoverSummaryForPerson, generateHandoverPatrolReminder, getScopeDevicesForHandover } from '@/domain/handover'
import {
  collectDelegations,
  getOperatorOptions,
  getCurrentOperator,
  setCurrentOperator,
  getDeviceTodos,
  verifyDelegation,
  transferResponsibility,
  completeHandoverMaintenance,
  dispatchHandoverToDeviceTodos,
  getDelegationsForHandover,
  getTransferState,
  type DelegationInfo,
  type DeviceTodo,
  type OperatorOption,
} from '@/domain/handover-ops'
import { rejectAuditAndRevert } from '@/domain/audit'
import { planktonEcologicalIndicator } from '@/domain/plankton'
import { sedimentFlowJointTrend } from '@/domain/sediment'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const sideEffectNote = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const showCrossPanel = ref(false)

// 交班场景：当前办理人身份、代办委托、设备待办与行级提交锁
const currentOperator = ref<string>(getCurrentOperator())
const operatorOptions = ref<OperatorOption[]>([])
const delegations = ref<DelegationInfo[]>([])
const deviceTodos = ref<DeviceTodo[]>([])
const verifyInputs = ref<Record<string, string>>({})
const actionLock = ref<number | string>('')

watch(currentOperator, (name) => {
  setCurrentOperator(name)
})

function refreshScenarioExtras() {
  operatorOptions.value = getOperatorOptions()
  delegations.value = collectDelegations()
  deviceTodos.value = getDeviceTodos()
}

function useActor(name: string) {
  currentOperator.value = name || ''
}

function hasTransferableProxy(row: EntryRow): boolean {
  if (meta.key !== 'handover') return false
  const list = getDelegationsForHandover(row)
  const state = getTransferState(row, list)
  return !state.transferred && list.some((d) => !d.revoked && Boolean(d.agent))
}

function transferStateForRow(row: EntryRow) {
  return getTransferState(row, getDelegationsForHandover(row))
}

async function onVerifyDelegation(d: DelegationInfo) {
  errorMessage.value = ''
  sideEffectNote.value = ''
  const result = verifyDelegation(d.code, verifyInputs.value[d.code] ?? '')
  if (!result.ok) {
    errorMessage.value = result.message
  } else {
    sideEffectNote.value = result.message
    verifyInputs.value[d.code] = ''
  }
  refreshScenarioExtras()
}

async function handleCompleteRow(row: EntryRow) {
  if (actionLock.value !== '') return
  actionLock.value = Number(row.id) || String(row.id)
  errorMessage.value = ''
  sideEffectNote.value = ''
  try {
    const result = completeHandoverMaintenance({
      selector: String(row['登记编号'] ?? row.id),
      actor: currentOperator.value.trim() || undefined,
    })
    // 先刷新列表/面板（reload 会清空错误条），再呈现办理结果，
    // 保证幂等拒绝等业务回执不会被刷新抹掉。
    await reload()
    refreshScenarioExtras()
    if (showCrossPanel.value) buildCrossPanelData()
    if (!result.ok) errorMessage.value = result.message
    else sideEffectNote.value = result.message
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '办理失败'
  } finally {
    actionLock.value = ''
  }
}

async function handleTransferRow(row: EntryRow) {
  if (actionLock.value !== '') return
  actionLock.value = Number(row.id) || String(row.id)
  errorMessage.value = ''
  sideEffectNote.value = ''
  try {
    const result = transferResponsibility({
      selector: String(row['登记编号'] ?? row.id),
      actor: currentOperator.value.trim() || undefined,
    })
    await reload()
    refreshScenarioExtras()
    if (showCrossPanel.value) buildCrossPanelData()
    if (!result.ok) {
      errorMessage.value = result.message
    } else {
      sideEffectNote.value = result.message
      currentOperator.value = String((result as { agent?: string }).agent ?? currentOperator.value)
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '移交失败'
  } finally {
    actionLock.value = ''
  }
}

async function completeTodo(todo: DeviceTodo) {
  if (actionLock.value !== '') return
  actionLock.value = Number(todo.id) || String(todo.id)
  errorMessage.value = ''
  sideEffectNote.value = ''
  try {
    const result = completeHandoverMaintenance({
      selector: String(todo['来源交班编号'] ?? todo.id),
      actor: currentOperator.value.trim() || String(todo['接班人员'] ?? '').trim() || undefined,
    })
    await reload()
    refreshScenarioExtras()
    if (!result.ok) errorMessage.value = result.message
    else sideEffectNote.value = result.message
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '办理失败'
  } finally {
    actionLock.value = ''
  }
}

// 跨模块关联
const hasCrossModules = computed(() => {
  return ['station', 'patrol', 'flow', 'transfer', 'handover'].includes(props.moduleKey)
})

const crossModules = ref<Array<{ moduleKey: string; label: string; columns: string[]; rows: EntryRow[]; note?: string }>>([])

function buildCrossPanelData() {
  crossModules.value = []
  const data = allRows()

  if (props.moduleKey === 'station') {
    // 选取第一条已确认站点
    const confirmedStation = rows.value.find((r) => r.status === '已确认')
    if (confirmedStation) {
      const code = String(confirmedStation['站点编号'] || '')
      crossModules.value = [
        {
          moduleKey: 'water',
          label: '关联水质记录',
          columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
          rows: getWaterRecordsForStation(code),
        },
        {
          moduleKey: 'air',
          label: '关联气体分析',
          columns: ['监测点位', '二氧化硫', '氮氧化物', 'status'],
          rows: getAirRecordsForStation(code),
        },
        {
          moduleKey: 'noise',
          label: '关联噪声监测',
          columns: ['监测点位', '分贝读数', '监测时段', 'status'],
          rows: getNoiseRecordsForStation(code),
        },
        {
          moduleKey: 'patrol',
          label: '关联巡查路径',
          columns: ['起点编号', '终点编号', '路径长度', 'status'],
          rows: getPatrolPathsForStation(code),
        },
        {
          moduleKey: 'device',
          label: '关联监测设备',
          columns: ['设备编号', '校准日期', '下次维护', 'status'],
          rows: getDevicesForStation(code),
        },
      ]
      const alertSummary = getAlertSummaryForStation(code)
      if (alertSummary.total > 0) {
        crossModules.value.push({
          moduleKey: 'alert',
          label: `超标报警汇总 (共${alertSummary.total}条)`,
          columns: [],
          rows: [],
        })
      }
    }
  } else if (props.moduleKey === 'patrol') {
    const confirmedPatrol = rows.value.find((r) => r.status === '已确认')
    if (confirmedPatrol) {
      const start = String(confirmedPatrol['起点编号'] || '')
      const end = String(confirmedPatrol['终点编号'] || '')
      crossModules.value = [
        {
          moduleKey: 'water',
          label: '路径覆盖水质记录',
          columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
          rows: (data['water'] || []).filter((r) => {
            const pt = String(r['采样点位'] || '')
            return pt.includes(start) || pt.includes(end)
          }),
        },
      ]
    }
  } else if (props.moduleKey === 'flow') {
    const confirmedFlow = rows.value.find((r) => r.status === '已确认')
    if (confirmedFlow) {
      const section = String(confirmedFlow['断面编号'] || '')
      const snap = sectionMonitoringSnapshot(section)
      crossModules.value = [
        {
          moduleKey: 'summary',
          label: `断面 ${section} 综合监测`,
          columns: [],
          rows: [],
        },
      ]
    }
  } else if (props.moduleKey === 'transfer') {
    const confirmedTransfer = rows.value.find((r) => r.status === '已确认')
    if (confirmedTransfer) {
      const sampleCode = String(confirmedTransfer['样品编号'] || '')
      const trace = buildSampleTrace(sampleCode)
      crossModules.value = [
        {
          moduleKey: 'trace',
          label: `样品 ${sampleCode} 追溯链路 (${trace.totalTransferSteps}步流转)`,
          columns: [],
          rows: [],
        },
      ]
    }
  } else if (props.moduleKey === 'handover') {
    // 每份交班都按「交班人员真实姓名」精确归属展开设备，
    // 避免列表里存在多条交班时只取最后一条而漏看本次目标交班。
    const handovers = rows.value.length > 0 ? rows.value : allRows()['handover'] ?? []
    for (const handover of handovers) {
      const person = String(handover['交班人员'] || '')
      const successor = String(handover['接班人员'] || '')
      const code = String(handover['登记编号'] || handover.id)
      const scope = getScopeDevicesForHandover(handover)
      const reminder = generateHandoverPatrolReminder(handover)
      const summary = handoverSummaryForPerson(person)
      crossModules.value.push({
        moduleKey: `handover-${String(handover.id)}`,
        label: `交班 ${code}｜${person} → ${successor}：本次归属待巡检设备`,
        columns: ['设备编号', '负责人', '下次维护', 'status'],
        rows: scope,
        note: `${reminder.message}；精确归属设备 ${scope.length} 台，汇总待处理 ${summary.totalPendingItems} 项（其中设备 ${summary.unmatchedDevices} 台）。同名近似人员名下设备不计入。`,
      })
    }
  }
}

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runActionWithSideEffect(action: string, row: EntryRow) {
  errorMessage.value = ''
  sideEffectNote.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)

    // 执行跨模块副作用
    const note = applyCrossModuleSideEffect(action, row)
    if (note) sideEffectNote.value = note

    await reload()
    refreshScenarioExtras()
    if (showCrossPanel.value) buildCrossPanelData()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

function applyCrossModuleSideEffect(action: string, row: EntryRow): string {
  const notes: string[] = []

  // 水质记录提交确认 → 触发超标报警检查
  if (props.moduleKey === 'water' && action === '提交确认') {
    const { alert } = submitWaterWithAlertCheck(row)
    if (alert) notes.push(`自动生成超标报警 #${alert.id}`)
  }

  // 噪声监测提交确认 → 触发噪声报警
  if (props.moduleKey === 'noise' && action === '提交确认') {
    const alert = checkNoiseAndAlert(row)
    if (alert) notes.push(`噪声超标，已生成报警 #${alert.id}`)
  }

  // 气体分析提交确认 → 触发空气质控报警
  if (props.moduleKey === 'air' && action === '提交确认') {
    const alert = checkAirAndAlert(row)
    if (alert) notes.push(`气体超标，已生成报警 #${alert.id}`)
  }

  // 标样核查完成 → 核查结果异常报警 + 设备状态更新
  if (props.moduleKey === 'calibration' && action === '完成核查') {
    const alert = checkCalibrationAndAlert(row)
    if (alert) notes.push(`核查异常，已生成报警 #${alert.id}`)
    const { message } = updateDeviceOnCalibration(row)
    notes.push(message)
  }

  // 分析报告生成 → 触发审核
  if (props.moduleKey === 'lab' && action === '生成报告') {
    const audit = createAuditForLabReport(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 监测月报提交 → 触发审核
  if (props.moduleKey === 'monthly' && action === '提交月报') {
    const audit = createAuditOnMonthlyConfirm(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 超标报警确认 → 生成班次交班
  if (props.moduleKey === 'alert' && action === '发出报警') {
    const todo = createHandoverOnAlertConfirm(row)
    if (todo) notes.push(`已生成交班待办 #${todo.id}`)
  }

  // 样品流转确认 → 生成标样核查建议
  if (props.moduleKey === 'transfer' && action === '提交确认') {
    const sampleCode = String(row['样品编号'] || '')
    const cal = suggestCalibrationForSample(sampleCode)
    if (cal) notes.push(`建议标样核查 #${cal.id}`)
  }

  // 设备确认 → 检测过期生成交班
  if (props.moduleKey === 'device' && action === '提交确认') {
    createHandoverTodoForOverdueDevice(row)
    const overdue = new Date(String(row['下次维护'] || '')).getTime() < Date.now()
    if (overdue) notes.push(`设备已过期，自动生成交班待办`)
  }

  // 审核不通过 → 撤回关联记录
  if (props.moduleKey === 'audit' && action === '提交审核') {
    const { revertCount } = rejectAuditAndRevert(row)
    if (revertCount > 0) notes.push(`审核不通过，已撤回 ${revertCount} 条关联记录`)
  }

  // 班次交班确认 → 生成巡检提醒，并把本次归属设备分派落到设备待办
  if (props.moduleKey === 'handover' && action === '确认交班') {
    const { message } = generateHandoverPatrolReminder(row)
    const dispatch = dispatchHandoverToDeviceTodos(row)
    notes.push(message)
    notes.push(dispatch.message)
  }

  return notes.join('；')
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    refreshScenarioExtras()
    if (showCrossPanel.value) buildCrossPanelData()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

watch(showCrossPanel, (val) => {
  if (val) buildCrossPanelData()
})

onMounted(() => {
  refreshScenarioExtras()
  void reload()
})
</script>